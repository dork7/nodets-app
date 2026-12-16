import { randomBytes } from 'crypto';
import { Response } from 'express';

/**
 * Renders an EJS page whose <script> tags carry `nonce="<%= nonce %>"`. The nonce is new for
 * every response and is the only thing that lets a script run, so the page must not be cached.
 */
export const renderPage = (
 res: Response,
 view: string,
 directives: string[] = [],
 data: Record<string, unknown> = {}
): void => {
 const nonce = randomBytes(18).toString('base64url');
 res.setHeader('Cache-Control', 'no-store');
 res.setHeader(
  'Content-Security-Policy',
  [`script-src 'nonce-${nonce}'`, "object-src 'none'", "base-uri 'none'", ...directives].join('; ')
 );
 res.render(view, { ...data, nonce });
};
