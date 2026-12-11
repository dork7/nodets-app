import express from 'express';
import request from 'supertest';
import { vi } from 'vitest';

vi.mock('@/common/utils/envConfig', () => ({
 env: {
  GITHUB_APP_CLIENT_ID: 'client',
  GITHUB_APP_CLIENT_SECRET: 'secret',
  OWNER_SESSION_SECRET: 'x'.repeat(40),
  OWNER_DASHBOARD_ORIGIN: 'https://dashboard.example',
 },
}));
vi.mock('@/server', () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));

import { seal } from '@/api/owner/auth';
import { declaredInputs, validateInputs } from '@/api/owner/github';
import { ownerRouter } from '@/api/owner/router';

const app = express();
app.use(express.json());
app.use('/owner', ownerRouter);
const session = (id = 54894721) =>
 `__Host-owner_session=${seal({ userId: id, token: 'test-token', csrf: 'csrf', expires: Date.now() + 60000 })}`;
const githubResponse = (data: unknown) => ({ ok: true, status: 200, json: async () => data });

beforeEach(() => {
 vi.unstubAllGlobals();
});

describe('owner dashboard access', () => {
 it('checks the GitHub numeric user ID before issuing a session', async () => {
  vi.stubGlobal(
   'fetch',
   vi.fn(async (url: string) =>
    url.includes('access_token') ? githubResponse({ access_token: 'not-owner-token' }) : githubResponse({ id: 42 })
   )
  );
  const state = `__Host-owner_oauth=${seal({ state: 'expected', expires: Date.now() + 60000 })}`;
  const response = await request(app).get('/owner/callback?state=expected&code=shortcode').set('Cookie', state);
  expect(response.status).toBe(403);
  expect(String(response.headers['set-cookie'])).not.toContain('__Host-owner_session=');
 });
 it('denies anonymous and non-owner sessions', async () => {
  expect((await request(app).get('/owner/api/repos')).status).toBe(401);
  expect((await request(app).get('/owner/api/repos').set('Cookie', session(42))).status).toBe(401);
 });
 it('requires origin and CSRF on mutations', async () => {
  expect(
   (await request(app).patch('/owner/api/repos/nodets-app/issues/1').set('Cookie', session()).send({})).status
  ).toBe(403);
  expect(
   (
    await request(app)
     .post('/owner/api/repos/nodets-app/workflows/1/dispatch')
     .set('Cookie', session())
     .set('Origin', 'https://evil.example')
     .set('X-CSRF-Token', 'csrf')
     .send({})
   ).status
  ).toBe(403);
 });
 it('rejects unknown workflow inputs and invalid choices', () => {
  const fields = declaredInputs(
   'on:\n  workflow_dispatch:\n    inputs:\n      target:\n        type: choice\n        required: true\n        options: [staging, production]\n'
  )!;
  expect(fields).toHaveLength(1);
  expect(() => validateInputs(fields, { target: 'staging', surprise: 'x' })).toThrow('Unknown workflow input');
  expect(() => validateInputs(fields, { target: 'other' })).toThrow('Invalid choice');
  expect(validateInputs(fields, { target: 'production' })).toEqual({ target: 'production' });
 });
 it('rejects editing a pull request before PATCH', async () => {
  const calls: string[] = [];
  vi.stubGlobal(
   'fetch',
   vi.fn(async (url: string) => {
    calls.push(url);
    if (url.includes('/user/installations?'))
     return githubResponse({ installations: [{ id: 1, account: { id: 54894721, login: 'dork7' } }] });
    if (url.includes('/user/installations/1/'))
     return githubResponse({
      repositories: [{ name: 'nodets-app', full_name: 'dork7/nodets-app', default_branch: 'main' }],
     });
    return githubResponse({ pull_request: {} });
   })
  );
  const response = await request(app)
   .patch('/owner/api/repos/nodets-app/issues/1')
   .set('Cookie', session())
   .set('Origin', 'https://dashboard.example')
   .set('X-CSRF-Token', 'csrf')
   .send({ title: 'Updated', body: '', labels: [], state: 'open' });
  expect(response.status).toBe(400);
  expect(calls).toHaveLength(3);
 });
 it('sends only validated issue edits to GitHub', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  vi.stubGlobal(
   'fetch',
   vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url.includes('/user/installations?'))
     return githubResponse({ installations: [{ id: 1, account: { id: 54894721, login: 'dork7' } }] });
    if (url.includes('/user/installations/1/'))
     return githubResponse({
      repositories: [{ name: 'nodets-app', full_name: 'dork7/nodets-app', default_branch: 'main' }],
     });
    return githubResponse({ number: 4, state: 'closed' });
   })
  );
  const body = { title: 'Fixed', body: 'Details', labels: ['bug'], state: 'closed' };
  const response = await request(app)
   .patch('/owner/api/repos/nodets-app/issues/4')
   .set('Cookie', session())
   .set('Origin', 'https://dashboard.example')
   .set('X-CSRF-Token', 'csrf')
   .send(body);
  expect(response.status).toBe(200);
  expect(JSON.parse(String(calls.at(-1)?.init?.body))).toEqual(body);
  expect(calls.at(-1)?.init?.method).toBe('PATCH');
 });
 it('dispatches only a declared workflow with validated inputs', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  vi.stubGlobal(
   'fetch',
   vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url.includes('/user/installations?'))
     return githubResponse({ installations: [{ id: 1, account: { id: 54894721, login: 'dork7' } }] });
    if (url.includes('/user/installations/1/'))
     return githubResponse({
      repositories: [{ name: 'nodets-app', full_name: 'dork7/nodets-app', default_branch: 'main' }],
     });
    if (url.includes('/actions/workflows?'))
     return githubResponse({
      workflows: [{ id: 7, name: 'Deploy', path: '.github/workflows/deploy.yml', state: 'active' }],
     });
    if (url.includes('/contents/'))
     return githubResponse({
      encoding: 'base64',
      content: Buffer.from(
       'on:\n  workflow_dispatch:\n    inputs:\n      target:\n        type: choice\n        options: [staging, production]\n'
      ).toString('base64'),
     });
    return githubResponse({ workflow_run_id: 77, html_url: 'https://github.com/dork7/nodets-app/actions/runs/77' });
   })
  );
  const response = await request(app)
   .post('/owner/api/repos/nodets-app/workflows/7/dispatch')
   .set('Cookie', session())
   .set('Origin', 'https://dashboard.example')
   .set('X-CSRF-Token', 'csrf')
   .send({ ref: 'main', inputs: { target: 'staging' } });
  expect(response.status).toBe(200);
  expect(response.body.run.id).toBe(77);
  expect(JSON.parse(String(calls.at(-1)?.init?.body))).toEqual({
   ref: 'main',
   inputs: { target: 'staging' },
   return_run_details: true,
  });
 });
});
