export class HttpError extends Error {
  status: number;
  details?: unknown;

  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export type ImageExt = 'jpg' | 'png' | 'webp';
export type ImageMimeType = 'image/jpeg' | 'image/png' | 'image/webp';

export interface ValidatedImagePayload {
  ext: ImageExt;
  mimeType: ImageMimeType;
  buffer: Buffer;
}

export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
// Base64 encoding expands payload size by ~33%; keep direct JSON fallback safely below Vercel's 4.5MB request limit
export const MAX_DIRECT_JSON_IMAGE_BYTES = 3 * 1024 * 1024;

export function detectImageBuffer(buffer: Buffer): Omit<ValidatedImagePayload, 'buffer'> | null {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
    return null;
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ext: 'jpg', mimeType: 'image/jpeg' };
  }
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { ext: 'png', mimeType: 'image/png' };
  }
  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return { ext: 'webp', mimeType: 'image/webp' };
  }
  return null;
}

export function validateImageBuffer(
  buffer: Buffer,
  expectedMimeOrExt?: string
): ValidatedImagePayload | null {
  const detected = detectImageBuffer(buffer);
  if (!detected) return null;

  if (expectedMimeOrExt) {
    const norm = expectedMimeOrExt.trim().toLowerCase();
    const matchesMime =
      norm === detected.mimeType ||
      (norm === 'image/jpg' && detected.ext === 'jpg') ||
      (norm === 'jpg' && detected.ext === 'jpg') ||
      (norm === 'jpeg' && detected.ext === 'jpg') ||
      norm === detected.ext;
    if (!matchesMime) {
      return null;
    }
  }
  return { ...detected, buffer };
}

export function normalizeDeclaredImageMime(
  mimeType: unknown
): { ext: ImageExt; mimeType: ImageMimeType } | null {
  if (typeof mimeType !== 'string') return null;
  const norm = mimeType.trim().toLowerCase();
  if (norm === 'image/jpeg' || norm === 'image/jpg') {
    return { ext: 'jpg', mimeType: 'image/jpeg' };
  }
  if (norm === 'image/png') {
    return { ext: 'png', mimeType: 'image/png' };
  }
  if (norm === 'image/webp') {
    return { ext: 'webp', mimeType: 'image/webp' };
  }
  return null;
}

export function validateImagePayload(
  dataUrl: unknown,
  maxBytes = MAX_IMAGE_BYTES
): ValidatedImagePayload | null {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) return null;
  const match = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!match) return null;

  const mimeSubtype = match[1].toLowerCase();
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length === 0 || buffer.length > maxBytes) return null;

  return validateImageBuffer(buffer, mimeSubtype);
}

export function mimeTypeFromFilename(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}
