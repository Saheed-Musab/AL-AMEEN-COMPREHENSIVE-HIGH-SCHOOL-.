import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { consumeSqliteRateLimit } from './db.ts';
import { getStore } from './store/index.ts';
import { getSupabaseAdmin } from './supabase.ts';

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export interface RateLimitPolicy {
  scope: string;
  limit: number;
  windowSeconds: number;
  message: string;
}

const MAX_RATE_LIMIT = 1000;
const MAX_WINDOW_SECONDS = 86400;
const MAX_LOCAL_FALLBACK_ENTRIES = 10000;

export function extractClientIp(req: Request): string {
  // Rely on Express's configured `trust proxy` resolution (`req.ip`) first so clients cannot spoof X-Forwarded-For
  const trustedIp = typeof req.ip === 'string' ? req.ip.trim() : '';
  if (trustedIp) return trustedIp.slice(0, 128);
  const remote = typeof req.socket?.remoteAddress === 'string' ? req.socket.remoteAddress.trim() : '';
  return (remote || 'unknown').slice(0, 128);
}

function getBucketHmacKey(): string {
  return (
    process.env.RATE_LIMIT_HASH_SECRET ||
    process.env.SESSION_SECRET ||
    process.env.SUPABASE_SECRET_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    ''
  ).trim();
}

export function hashRateLimitBucketKey(scope: string, identifier: string): string {
  const safeScope = scope.trim().slice(0, 64) || 'default';
  const safeId = identifier.trim().slice(0, 256) || 'unknown';
  const hmacKey = getBucketHmacKey();
  if (hmacKey) {
    return crypto.createHmac('sha256', hmacKey).update(`${safeScope}:${safeId}`).digest('hex');
  }
  return crypto.createHash('sha256').update(`alameen-rl:${safeScope}:${safeId}`).digest('hex');
}

function clampBound(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

let warnedMissingRateLimitRpc = false;
let lastRpcFailureLogAt = 0;

/**
 * Emergency rate-limit fallback using an in-process Map.
 * - Enforcement is strictly limited to the current Node.js process / serverless instance.
 * - It does NOT provide globally distributed enforcement across multiple Vercel instances.
 * - The Supabase `consume_rate_limit` PostgreSQL RPC remains the primary distributed rate limiter.
 */
const localEmergencyFallback = new Map<string, { count: number; expiresAt: number }>();

function logRpcFailure(reason: string): void {
  const now = Date.now();
  if (now - lastRpcFailureLogAt >= 60_000) {
    lastRpcFailureLogAt = now;
    console.error(
      `[Al-Ameen] Distributed rate-limit RPC error (${reason}); enforcing instance-local in-process fallback limiter only (not globally distributed across serverless instances).`
    );
  }
}

function consumeEmergencyLocalFallback(
  bucketKey: string,
  limit: number,
  windowSeconds: number
): RateLimitResult {
  const now = Date.now();
  if (localEmergencyFallback.size >= MAX_LOCAL_FALLBACK_ENTRIES) {
    for (const [k, v] of localEmergencyFallback.entries()) {
      if (v.expiresAt <= now) localEmergencyFallback.delete(k);
    }
    while (localEmergencyFallback.size >= MAX_LOCAL_FALLBACK_ENTRIES) {
      const oldestKey = localEmergencyFallback.keys().next().value;
      if (oldestKey === undefined) break;
      localEmergencyFallback.delete(oldestKey);
    }
  }
  const existing = localEmergencyFallback.get(bucketKey);
  if (!existing || existing.expiresAt <= now) {
    localEmergencyFallback.set(bucketKey, { count: 1, expiresAt: now + windowSeconds * 1000 });
    return { allowed: true, remaining: Math.max(0, limit - 1), retryAfterSeconds: 0 };
  }
  existing.count += 1;
  const allowed = existing.count <= limit;
  const remaining = Math.max(0, limit - existing.count);
  const retryAfterSeconds = allowed ? 0 : Math.max(1, Math.ceil((existing.expiresAt - now) / 1000));
  return { allowed, remaining, retryAfterSeconds };
}

export async function consumeDistributedRateLimit(params: {
  scope: string;
  identifier: string;
  limit: number;
  windowSeconds: number;
  mode?: 'supabase' | 'sqlite';
}): Promise<RateLimitResult> {
  const safeLimit = clampBound(params.limit, 1, MAX_RATE_LIMIT, 10);
  const safeWindow = clampBound(params.windowSeconds, 1, MAX_WINDOW_SECONDS, 60);
  const bucketKey = hashRateLimitBucketKey(params.scope, params.identifier);
  const activeMode = params.mode || getStore().mode;

  if (activeMode === 'sqlite') {
    try {
      return consumeSqliteRateLimit(bucketKey, safeLimit, safeWindow);
    } catch (err) {
      logRpcFailure(err instanceof Error ? err.message : 'sqlite_error');
      return consumeEmergencyLocalFallback(bucketKey, safeLimit, safeWindow);
    }
  }

  try {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.rpc('consume_rate_limit', {
      p_bucket_key: bucketKey,
      p_limit: safeLimit,
      p_window_seconds: safeWindow,
    });

    if (error) {
      const code = (error as { code?: string }).code;
      if ((code === 'PGRST202' || code === '42883') && !warnedMissingRateLimitRpc) {
        warnedMissingRateLimitRpc = true;
        console.warn(
          '[Al-Ameen] Distributed rate limit RPC (consume_rate_limit) not found yet. Apply Migration 006 for multi-instance rate limiting.'
        );
      } else {
        logRpcFailure(code || error.message || 'rpc_error');
      }
      return consumeEmergencyLocalFallback(bucketKey, safeLimit, safeWindow);
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (!row || typeof row !== 'object') {
      logRpcFailure('malformed_rpc_response');
      return consumeEmergencyLocalFallback(bucketKey, safeLimit, safeWindow);
    }
    const r = row as { allowed?: unknown; remaining?: unknown; retry_after_seconds?: unknown };
    if (typeof r.allowed !== 'boolean') {
      logRpcFailure('invalid_rpc_payload');
      return consumeEmergencyLocalFallback(bucketKey, safeLimit, safeWindow);
    }
    return {
      allowed: r.allowed,
      remaining: Math.max(0, Number(r.remaining ?? 0)),
      retryAfterSeconds: Math.max(0, Number(r.retry_after_seconds ?? 0)),
    };
  } catch (err) {
    logRpcFailure(err instanceof Error ? err.message : 'unexpected_rpc_exception');
    return consumeEmergencyLocalFallback(bucketKey, safeLimit, safeWindow);
  }
}

export function createDistributedRateLimit(policy: RateLimitPolicy) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const ip = extractClientIp(req);
      const safeLimit = clampBound(policy.limit, 1, MAX_RATE_LIMIT, 10);
      const safeWindow = clampBound(policy.windowSeconds, 1, MAX_WINDOW_SECONDS, 60);
      const result = await consumeDistributedRateLimit({
        scope: policy.scope,
        identifier: ip,
        limit: safeLimit,
        windowSeconds: safeWindow,
      });

      res.setHeader('X-RateLimit-Limit', String(safeLimit));
      res.setHeader('X-RateLimit-Remaining', String(result.remaining));

      if (!result.allowed) {
        res.setHeader('Retry-After', String(Math.max(1, result.retryAfterSeconds)));
        res.status(429).json({ error: policy.message });
        return;
      }

      next();
    } catch (err) {
      next(err);
    }
  };
}
