import { useEffect, useRef, useState } from 'react';

// In-memory session token store (never persisted in localStorage/sessionStorage)
let authToken: string | null = null;
let onUnauthorizedHandler: ((path: string) => void) | null = null;

export class ApiError extends Error {
  status: number;
  details?: Record<string, unknown>;

  constructor(status: number, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
  }
}

export function setInMemoryToken(token: string | null): void {
  authToken = token;
}

export function getInMemoryToken(): string | null {
  return authToken;
}

export function setUnauthorizedHandler(handler: ((path: string) => void) | null): void {
  onUnauthorizedHandler = handler;
}

export async function apiRequest<T = unknown>(
  url: string,
  options: RequestInit = {}
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'XMLHttpRequest');
  }
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }

  const res = await fetch(url, {
    ...options,
    credentials: options.credentials ?? 'same-origin',
    headers,
  });
  const text = await res.text();
  let data: unknown = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { message: text };
    }
  }

  if (!res.ok) {
    const errMsg =
      typeof data === 'object' && data !== null && 'error' in data
        ? String((data as { error: unknown }).error)
        : `Request failed (${res.status})`;
    const details =
      typeof data === 'object' && data !== null && 'details' in data && typeof (data as { details: unknown }).details === 'object'
        ? ((data as { details: Record<string, unknown> }).details ?? undefined)
        : undefined;
    if (res.status === 401 && url.startsWith('/api/portal/') && onUnauthorizedHandler) {
      onUnauthorizedHandler(url);
    }
    throw new ApiError(res.status, errMsg, details);
  }
  return data as T;
}

/**
 * Visibility-aware polling hook compatible with serverless architectures.
 * Pauses when tab is hidden and refreshes safely (deduped) on visibility or network reconnect.
 */
export function useVisibilityPolling(
  callback: () => void | Promise<void>,
  intervalMs: number,
  enabled = true
): void {
  const callbackRef = useRef(callback);
  callbackRef.current = callback;

  useEffect(() => {
    if (!enabled || intervalMs <= 0 || typeof window === 'undefined' || typeof document === 'undefined') {
      return;
    }

    let timer: ReturnType<typeof setTimeout> | null = null;
    let inFlight = false;
    let disposed = false;
    let lastRunAt = 0;

    const run = async () => {
      if (disposed || inFlight || document.hidden) return;
      inFlight = true;
      lastRunAt = Date.now();
      try {
        await callbackRef.current();
      } catch {
        // Callers handle and surface request errors explicitly
      } finally {
        inFlight = false;
      }
    };

    const schedule = () => {
      if (timer) clearTimeout(timer);
      if (disposed || document.hidden) return;
      timer = setTimeout(async () => {
        await run();
        schedule();
      }, intervalMs);
    };

    const handleVisibilityOrOnline = () => {
      if (disposed) return;
      if (document.hidden) {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        return;
      }
      if (Date.now() - lastRunAt >= 2000) {
        void run().finally(schedule);
      } else {
        schedule();
      }
    };

    schedule();
    document.addEventListener('visibilitychange', handleVisibilityOrOnline);
    window.addEventListener('online', handleVisibilityOrOnline);

    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', handleVisibilityOrOnline);
      window.removeEventListener('online', handleVisibilityOrOnline);
    };
  }, [intervalMs, enabled]);
}

/**
 * Fetches protected portal images (e.g. /api/portal/student-photo/...) with the in-memory Bearer token
 * and refreshes Supabase signed student-document URLs before expiry.
 */
export function useAuthorizedImageUrl(photoUrl?: string | null): string | null {
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!photoUrl) {
      setResolvedUrl(null);
      return;
    }

    const signedMatch = /\/storage\/v1\/object\/sign\/student-documents\/([a-f0-9-]+\.(?:jpg|png|webp))/i.exec(
      photoUrl
    );

    if (!photoUrl.startsWith('/api/portal/') && !signedMatch) {
      setResolvedUrl(photoUrl);
      return;
    }

    let cancelled = false;
    let objectUrl: string | null = null;
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;

    const loadSignedRefresh = async (filename: string) => {
      try {
        const res = await apiRequest<{ url: string; expiresIn?: number }>(
          `/api/portal/student-photo/${filename}?format=signed-url`
        );
        if (cancelled) return;
        setResolvedUrl(res.url);
        const refreshDelayMs = Math.max(60_000, ((res.expiresIn ?? 3600) - 600) * 1000);
        refreshTimer = setTimeout(() => {
          void loadSignedRefresh(filename);
        }, refreshDelayMs);
      } catch {
        if (!cancelled) setResolvedUrl(null);
      }
    };

    if (signedMatch) {
      setResolvedUrl(photoUrl);
      refreshTimer = setTimeout(() => {
        void loadSignedRefresh(signedMatch[1]);
      }, 45 * 60 * 1000);
      return () => {
        cancelled = true;
        if (refreshTimer) clearTimeout(refreshTimer);
      };
    }

    const headers = new Headers();
    if (authToken) {
      headers.set('Authorization', `Bearer ${authToken}`);
    }

    fetch(photoUrl, { credentials: 'same-origin', headers })
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (cancelled || !blob) return;
        objectUrl = URL.createObjectURL(blob);
        setResolvedUrl(objectUrl);
      })
      .catch(() => {
        if (!cancelled) setResolvedUrl(null);
      });

    return () => {
      cancelled = true;
      if (refreshTimer) clearTimeout(refreshTimer);
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [photoUrl]);

  return resolvedUrl;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to encode image payload.'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read optimized image.'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Client-side image optimization returning a compressed JPEG/PNG Blob and MIME type.
 */
export async function optimizeImageToBlob(
  file: File,
  maxDimension = 1600
): Promise<{ blob: Blob; mimeType: 'image/jpeg' | 'image/png' }> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Please choose a valid JPEG, PNG, or WebP image file.');
  }
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bitmap.close();
    throw new Error('Image processing unavailable in this browser.');
  }
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  const outputMime: 'image/jpeg' | 'image/png' = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, outputMime, 0.86));
  if (!blob || blob.size === 0) {
    throw new Error('Could not process image file.');
  }
  return { blob, mimeType: outputMime };
}

/**
 * Client-side image optimization: resizes large camera photos to maxDimension
 * and compresses to a JPEG/PNG Data URL.
 */
export async function optimizeImageFile(file: File, maxDimension = 1600): Promise<string> {
  const { blob } = await optimizeImageToBlob(file, maxDimension);
  return blobToDataUrl(blob);
}

type UploadInitResponse =
  | { mode: 'direct' }
  | {
      mode: 'signed';
      signedUrl: string;
      token: string;
      path: string;
      bucket: string;
      filename: string;
      scope: 'public' | 'student';
    };

/**
 * 2-step signed upload flow for production Supabase Storage (avoids Vercel 4.5MB JSON body limit)
 * with transparent direct-JSON fallback when running against local SQLite storage.
 */
export async function uploadPortalImage(
  file: File,
  scope: 'public' | 'student',
  maxDimension = 1600
): Promise<string> {
  const { blob, mimeType } = await optimizeImageToBlob(file, maxDimension);
  if (blob.size > 4 * 1024 * 1024) {
    throw new Error('Optimized image still exceeds the 4MB upload limit. Choose a smaller photograph.');
  }

  const init = await apiRequest<UploadInitResponse>('/api/portal/upload-image/init', {
    method: 'POST',
    body: JSON.stringify({
      mime_type: mimeType,
      size_bytes: blob.size,
      scope,
    }),
  });

  if (init.mode === 'signed') {
    const fd = new FormData();
    fd.append('cacheControl', '3600');
    fd.append('', blob, init.filename);

    const putRes = await fetch(init.signedUrl, {
      method: 'PUT',
      headers: {
        'x-upsert': 'false',
      },
      body: fd,
    });
    if (!putRes.ok) {
      throw new Error(`Direct storage upload failed (${putRes.status}). Please retry.`);
    }

    const completed = await apiRequest<{ url: string }>('/api/portal/upload-image/complete', {
      method: 'POST',
      body: JSON.stringify({
        filename: init.filename,
        scope,
        expected_mime: mimeType,
      }),
    });
    return completed.url;
  }

  const dataUrl = await blobToDataUrl(blob);
  const direct = await apiRequest<{ url: string }>('/api/portal/upload-image', {
    method: 'POST',
    body: JSON.stringify({ data_url: dataUrl, scope }),
  });
  return direct.url;
}

