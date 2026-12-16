const SECRET_HEADERS = new Set(['cookie', 'set-cookie', 'authorization', 'proxy-authorization', 'x-csrf-token']);
// These hold whole URLs, which can carry the OAuth code and state.
const URL_HEADERS = new Set(['referer', 'location']);
const REDACTED = '[Redacted]';

type Fields = Record<string, unknown>;

const withoutQuery = (url: string): string => url.split(/[?#]/)[0];

/** Returns a copy: the originals are still in use by the request being logged. */
export const redactHeaders = (headers: Fields = {}): Fields =>
 Object.fromEntries(
  Object.entries(headers).map(([name, value]) => {
   const key = name.toLowerCase();
   if (SECRET_HEADERS.has(key)) return [name, REDACTED];
   return [name, URL_HEADERS.has(key) && typeof value === 'string' ? withoutQuery(value) : value];
  })
 );

export const redactRequest = (request: Fields): Fields => {
 const safe: Fields = { ...request, headers: redactHeaders(request.headers as Fields) };
 // Express matches paths case-insensitively, so this must too.
 if (typeof request.url === 'string' && /^\/owner(?:[/?#]|$)/i.test(request.url)) {
  safe.url = withoutQuery(request.url);
  safe.query = {};
 }
 return safe;
};

export const redactResponse = (response: Fields): Fields => ({
 ...response,
 headers: redactHeaders(response.headers as Fields),
});
