import express from 'express';
import request from 'supertest';
import { vi } from 'vitest';

vi.mock('@/common/utils/envConfig', () => ({ env: { isProduction: true } }));

import { requestLogger } from '@/common/middleware/requestLogger';

const lines: string[] = [];
const app = express();
app.use(requestLogger({ stream: { write: (line: string) => lines.push(line) } as never }));
app.get('/owner/callback', (_req, res) => {
 res.cookie('__Host-owner_session', 'SECRET-set-cookie');
 res.status(403).json({});
});
app.get('/owner/login', (_req, res) =>
 res.status(200).setHeader('Location', 'https://github.com/x?state=SECRET-location').end()
);
app.get('/plain', (_req, res) => res.json({}));
app.get('/boom', () => {
 throw new Error('visible failure');
});

const send = (path: string) =>
 request(app)
  .get(path)
  .set('Cookie', '__Host-owner_session=SECRET-cookie')
  .set('Authorization', 'Bearer SECRET-authorization')
  .set('X-CSRF-Token', 'SECRET-csrf')
  .set('Referer', 'https://dashboard.example/owner/callback?code=SECRET-referer')
  .set('User-Agent', 'test-agent');

describe('request logger redaction', () => {
 beforeEach(() => {
  lines.length = 0;
 });

 it.each([
  '/plain',
  '/owner/callback?code=SECRET-code&state=SECRET-state',
  '/OWNER/Callback/?code=SECRET-code',
  '/owner/login',
  '/boom',
 ])('keeps credentials out of every log line for %s', async (path) => {
  await send(path);
  expect(lines.length).toBeGreaterThan(1);
  expect(lines.join('')).not.toContain('SECRET');
 });

 it('still logs the details needed to debug a request', async () => {
  await send('/plain?page=2');
  const last = JSON.parse(lines.at(-1)!);
  expect(last.request).toMatchObject({ method: 'GET', url: '/plain?page=2', headers: { 'user-agent': 'test-agent' } });
  expect(last.response.statusCode).toBe(200);
 });

 it('does not change the headers the application itself sees', async () => {
  const seen: unknown[] = [];
  const inner = express();
  inner.use(requestLogger({ stream: { write: () => undefined } as never }));
  inner.get('/owner/callback', (req, res) => {
   seen.push(req.headers.cookie, req.query.code);
   res.json({});
  });
  await request(inner).get('/owner/callback?code=abc').set('Cookie', 'a=b');
  expect(seen).toEqual(['a=b', 'abc']);
 });
});
