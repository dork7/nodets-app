import { Response } from 'express';

// Types a browser displays without running anything in them.
const INLINE_TYPES = new Set([
 'image/png',
 'image/jpeg',
 'image/gif',
 'image/webp',
 'image/avif',
 'image/bmp',
 'text/plain',
 'text/markdown',
 'text/csv',
 'application/json',
 'application/pdf',
]);
const SVG = 'image/svg+xml';
const DOWNLOAD_TYPE = 'application/octet-stream';

/**
 * Sends a stored file. The uploader chooses the MIME type, so only known passive
 * types keep theirs; anything else is sent as a plain download.
 */
export const sendStoredFile = (
 res: Response,
 stream: NodeJS.ReadableStream,
 file: { mimetype?: string; name?: string; disposition?: string }
): void => {
 const declared = (file.mimetype ?? '').split(';')[0].trim().toLowerCase();
 const inline = INLINE_TYPES.has(declared);

 // res.attachment() also guesses a Content-Type from the name, so the type is set after it.
 if (file.name) res.attachment(file.name);
 else res.setHeader('Content-Disposition', file.disposition ?? 'attachment');
 if (inline) {
  res.setHeader('Content-Disposition', String(res.getHeader('Content-Disposition')).replace(/^attachment/, 'inline'));
 }

 // SVG keeps its type so <img> works, but stays a download when opened directly.
 res.setHeader('Content-Type', inline || declared === SVG ? declared : DOWNLOAD_TYPE);
 res.setHeader('X-Content-Type-Options', 'nosniff');
 // Browser PDF viewers refuse to load inside a CSP sandbox.
 res.setHeader(
  'Content-Security-Policy',
  declared === 'application/pdf' ? "default-src 'none'" : "default-src 'none'; sandbox"
 );
 stream.pipe(res);
};
