import type { NextFunction, Response } from 'express';
import type { AuthenticatedRequest, UserRole } from '../auth.ts';
import {
  assertSupabaseProjectMatches,
  getSupabaseConfig,
  isProductionEnvironment,
} from '../supabase.ts';
import { HttpError } from '../media.ts';
import {
  clearSessionCookie,
  extractSessionToken,
  isTrustedSameOriginMutation,
} from '../sessionCookie.ts';
import { SqliteStore } from './sqliteStore.ts';
import { SupabaseStore } from './supabaseStore.ts';
import type { SchoolStore } from './types.ts';

import { initDatabase } from '../db.ts';

let sqliteInstance: SqliteStore | null = null;
let supabaseInstance: SupabaseStore | null = null;
let supabaseSchemaReady: boolean | null = null;

function isSchemaNotInitializedError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof HttpError && err.status === 503 && err.message.includes('school tables initialized yet')) {
    return true;
  }
  const anyErr = err as { code?: string; message?: string };
  if (anyErr.code === 'PGRST205' || anyErr.code === '42P01') return true;
  if (typeof anyErr.message === 'string' && (anyErr.message.includes('schema cache') || anyErr.message.includes('does not have the Al-Ameen school tables'))) {
    return true;
  }
  return false;
}

function getSqliteStore(): SqliteStore {
  if (!sqliteInstance) {
    initDatabase();
    sqliteInstance = new SqliteStore();
  }
  return sqliteInstance;
}

function getSupabaseStore(): SupabaseStore {
  if (!supabaseInstance) {
    supabaseInstance = new SupabaseStore();
  }
  return supabaseInstance;
}

export function getStore(): SchoolStore {
  const cfg = getSupabaseConfig();

  // In production, strictly enforce Supabase configuration with no SQLite fallback
  if (isProductionEnvironment()) {
    if (!cfg.isConfigured) {
      throw new HttpError(
        503,
        'Production deployment requires Supabase configuration (SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, SUPABASE_SECRET_KEY). Local SQLite fallback is disabled in production.'
      );
    }
    assertSupabaseProjectMatches(cfg);
    return getSupabaseStore();
  }

  // In development, if Supabase is not configured, use local SQLite
  if (!cfg.isConfigured) {
    return getSqliteStore();
  }

  // In development, if remote Supabase schema was already found to be unmigrated, use local SQLite
  if (supabaseSchemaReady === false) {
    return getSqliteStore();
  }

  // In development, if remote Supabase schema is verified ready, use Supabase
  if (supabaseSchemaReady === true) {
    return getSupabaseStore();
  }

  // Supabase is configured in dev, but schema readiness is not yet determined.
  // Wrap in a resilient proxy that tries Supabase and seamlessly falls back to SQLite if schema is not yet initialized.
  assertSupabaseProjectMatches(cfg);
  const supa = getSupabaseStore();

  return new Proxy(supa, {
    get(target, prop, receiver) {
      if (supabaseSchemaReady === false) {
        const sqlite = getSqliteStore();
        return Reflect.get(sqlite, prop, sqlite);
      }
      const orig = Reflect.get(target, prop, receiver);
      if (typeof orig !== 'function') {
        return orig;
      }
      return async function (...args: unknown[]) {
        if (supabaseSchemaReady === false) {
          const sqlite = getSqliteStore();
          const method = Reflect.get(sqlite, prop, sqlite);
          return typeof method === 'function' ? method.apply(sqlite, args) : method;
        }
        try {
          const result = await orig.apply(target, args);
          if (supabaseSchemaReady === null) {
            supabaseSchemaReady = true;
          }
          return result;
        } catch (err) {
          if (isSchemaNotInitializedError(err)) {
            console.warn(
              '[Al-Ameen] Remote Supabase tables not initialized yet. Serving from local SQLite database in development preview.'
            );
            supabaseSchemaReady = false;
            const sqlite = getSqliteStore();
            const method = Reflect.get(sqlite, prop, sqlite);
            return typeof method === 'function' ? method.apply(sqlite, args) : method;
          }
          throw err;
        }
      };
    },
  });
}

export async function requireStoreAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  let usedCookie = false;
  try {
    const extracted = extractSessionToken(req);
    if (!extracted) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    usedCookie = extracted.source === 'cookie';
    if (usedCookie && !isTrustedSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-site request rejected.' });
      return;
    }
    const session = await getStore().verifyRequestToken(extracted.token);
    if (!session) {
      if (usedCookie) clearSessionCookie(req, res);
      res.status(401).json({ error: 'Invalid or expired session.' });
      return;
    }
    req.user = session.user;
    req.tokenJti = session.tokenJti;
    req.tokenExp = session.tokenExp;
    next();
  } catch (err) {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (usedCookie) clearSessionCookie(req, res);
    res.status(401).json({ error: 'Authentication verification failed.' });
  }
}

export function requireStoreRoles(allowed: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!allowed.includes(req.user.role)) {
      res.status(403).json({ error: 'Insufficient permissions for this action.' });
      return;
    }
    next();
  };
}

export function handleRouteError(res: Response, err: unknown): void {
  if (err instanceof HttpError) {
    res.status(err.status).json(err.details ? { error: err.message, details: err.details } : { error: err.message });
    return;
  }
  console.error('API route error:', err);
  res.status(500).json({ error: 'An unexpected server error occurred.' });
}
