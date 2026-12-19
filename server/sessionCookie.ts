import type { Request, Response } from 'express';
import { isProductionEnvironment } from './supabase.ts';

export const SESSION_COOKIE_NAME = 'al_ameen_session';
const SESSION_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 12; // 12 hours (actual validity bounded by JWT exp)

export interface ExtractedToken {
  token: string;
  source: 'bearer' | 'cookie';
}

function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) return cookies;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    const rawVal = part.slice(eqIndex + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch {
      cookies[key] = rawVal;
    }
  }
  return cookies;
}

export function extractSessionToken(req: Request): ExtractedToken | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) {
      return { token: bearer, source: 'bearer' };
    }
  }

  const cookies = parseCookieHeader(req.headers.cookie);
  const cookieToken = (cookies[SESSION_COOKIE_NAME] || '').trim();
  if (cookieToken) {
    return { token: cookieToken, source: 'cookie' };
  }

  return null;
}

function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const forwardedProto = String(req.get('x-forwarded-proto') || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return forwardedProto === 'https';
}

function buildCookieAttributes(req: Request, maxAgeSeconds: number): string {
  const secure = isProductionEnvironment() || isHttpsRequest(req);
  const attrs = [
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (secure) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  return attrs.join('; ');
}

export function setSessionCookie(req: Request, res: Response, token: string): void {
  const safeToken = encodeURIComponent(token);
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=${safeToken}; ${buildCookieAttributes(req, SESSION_COOKIE_MAX_AGE_SECONDS)}`
  );
}

export function clearSessionCookie(req: Request, res: Response): void {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=; ${buildCookieAttributes(req, 0)}`
  );
}

function isMutatingMethod(method: string): boolean {
  const upper = method.toUpperCase();
  return upper === 'POST' || upper === 'PUT' || upper === 'PATCH' || upper === 'DELETE';
}

export function isTrustedSameOriginMutation(req: Request): boolean {
  if (!isMutatingMethod(req.method)) return true;

  // Custom non-simple request header guarantees same-origin or CORS-preflighted caller
  const requestedWith = String(req.get('x-requested-with') || '').trim();
  if (requestedWith.length > 0) {
    return true;
  }

  const origin = req.get('origin');
  if (!origin) return false;

  let originHost = '';
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }

  const expectedHost = String(req.get('x-forwarded-host') || req.get('host') || '')
    .split(',')[0]
    .trim()
    .toLowerCase();

  return Boolean(originHost && expectedHost && originHost === expectedHost);
}
