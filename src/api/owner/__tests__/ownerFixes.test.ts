import express from 'express';
import path from 'path';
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

const OWNER_ID = 54894721;
const app = express();
app.set('views', path.resolve('src/public'));
app.use(express.json());
app.use('/owner', ownerRouter);

const session = (csrf = 'csrf') =>
 `__Host-owner_session=${seal({ userId: OWNER_ID, token: 'test-token', csrf, expires: Date.now() + 60000 })}`;

type Reply = { status?: number; data?: unknown };
type Call = { url: URL; init?: RequestInit };
/** Fake GitHub: the routes given here, plus one installation holding `repos`. */
const mockGitHub = (reply: (url: URL, init?: RequestInit) => Reply | undefined, repos = ['nodets-app']) => {
 const calls: Call[] = [];
 vi.stubGlobal(
  'fetch',
  vi.fn(async (input: string, init?: RequestInit) => {
   const url = new URL(input);
   calls.push({ url, init });
   let result = reply(url, init);
   if (!result && url.pathname === '/user/installations')
    result = { data: { installations: [{ id: 1, account: { id: OWNER_ID, login: 'dork7' } }] } };
   if (!result && url.pathname === '/user/installations/1/repositories') {
    const page = Number(url.searchParams.get('page') || 1);
    result = {
     data: {
      repositories: repos
       .slice((page - 1) * 100, page * 100)
       .map((name) => ({ name, full_name: `dork7/${name}`, default_branch: 'main' })),
     },
    };
   }
   const { status = 200, data = {} } = result ?? { status: 404 };
   return { ok: status < 300, status, json: async () => data };
  })
 );
 return calls;
};
const file = (source: string): Reply => ({
 data: { encoding: 'base64', content: Buffer.from(source).toString('base64') },
});
const logout = (cookie: string, csrf = 'csrf') =>
 request(app)
  .post('/owner/api/logout')
  .set('Cookie', cookie)
  .set('Origin', 'https://dashboard.example')
  .set('X-CSRF-Token', csrf);

beforeEach(() => {
 vi.unstubAllGlobals();
});

describe('owner session', () => {
 it('is readable on the navigation GitHub sends back', async () => {
  mockGitHub((url) => {
   if (url.pathname === '/login/oauth/access_token') return { data: { access_token: 'token' } };
   if (url.pathname === '/user') return { data: { id: OWNER_ID } };
  });
  const state = `__Host-owner_oauth=${seal({ state: 'expected', expires: Date.now() + 60000 })}`;
  const response = await request(app).get('/owner/callback?state=expected&code=code').set('Cookie', state);
  expect(response.headers.location).toBe('/owner');
  const cookie = (response.headers['set-cookie'] as unknown as string[]).find((c) => c.includes('owner_session'));
  expect(cookie).toMatch(/SameSite=Lax/);
  expect(cookie).toMatch(/HttpOnly; Secure/);
 });

 it('revokes the GitHub token and rejects copied cookies after sign-out', async () => {
  const calls = mockGitHub((url, init) => (init?.method === 'DELETE' ? { status: 204 } : undefined));
  const copied = session('signed-out');
  expect((await request(app).get('/owner/api/session').set('Cookie', copied)).status).toBe(200);

  const response = await logout(copied, 'signed-out');
  expect(response.body).toEqual({ success: true, githubRevoked: true });
  expect(String(response.headers['set-cookie'])).toContain('__Host-owner_session=;');
  const revoke = calls.at(-1)!;
  expect(revoke.url.href).toBe('https://api.github.com/applications/client/token');
  expect(revoke.init?.method).toBe('DELETE');
  expect(JSON.parse(String(revoke.init?.body))).toEqual({ access_token: 'test-token' });
  expect((revoke.init?.headers as Record<string, string>).Authorization).toBe(
   `Basic ${Buffer.from('client:secret').toString('base64')}`
  );

  expect((await request(app).get('/owner/api/session').set('Cookie', copied)).status).toBe(401);
  expect((await request(app).get('/owner/api/session').set('Cookie', session('other'))).status).toBe(200);
 });

 it('still ends the session when GitHub cannot revoke the token', async () => {
  mockGitHub((_url, init) => (init?.method === 'DELETE' ? { status: 500 } : undefined));
  const copied = session('github-down');
  const response = await logout(copied, 'github-down');
  expect(response.body).toEqual({ success: true, githubRevoked: false });
  expect((await request(app).get('/owner/api/session').set('Cookie', copied)).status).toBe(401);
 });

 it('has a signed-out page that does not start sign-in by itself', async () => {
  const response = await request(app).get('/owner/signed-out');
  expect(response.status).toBe(200);
  expect(response.text).toContain('You are signed out');
  expect(response.text).toContain('href="/owner/login"');
 });

 it('uses a new unguessable script nonce for every page', async () => {
  const load = async () => {
   const response = await request(app).get('/owner').set('Cookie', session());
   const nonce = /script-src 'nonce-([^']+)';/.exec(response.headers['content-security-policy'])?.[1];
   expect(response.text).toContain(`<script nonce="${nonce}">`);
   return nonce;
  };
  const [first, second] = [await load(), await load()];
  expect(first).toMatch(/^[\w-]{22,}$/);
  expect(first).not.toBe(second);
 });
});

describe('workflow listing', () => {
 const listing = (files: Record<string, Reply>) =>
  mockGitHub((url) => {
   if (url.pathname.endsWith('/actions/workflows'))
    return {
     data: {
      workflows: Object.keys(files).map((name, i) => ({
       id: i + 1,
       name,
       path: `.github/workflows/${name}.yml`,
       state: 'active',
      })),
     },
    };
   const match = /contents\/\.github\/workflows\/(.+)\.yml$/.exec(url.pathname);
   return match ? files[match[1]] : undefined;
  });
 const list = () => request(app).get('/owner/api/repos/nodets-app/workflows?ref=old').set('Cookie', session());

 it('lists the rest when a file is missing at the ref or cannot be parsed', async () => {
  listing({
   good: file('on: workflow_dispatch'),
   absent: { status: 404 },
   broken: file('on: [unclosed'),
   push: file('on: push'),
  });
  const response = await list();
  expect(response.status).toBe(200);
  expect(response.body.workflows.map((w: { name: string }) => w.name)).toEqual(['good']);
  expect(response.body.skipped).toEqual([
   { name: 'absent', reason: 'not at this branch or tag' },
   { name: 'broken', reason: 'file could not be read' },
  ]);
 });

 it('still reports a GitHub failure that affects the whole list', async () => {
  listing({ good: file('on: workflow_dispatch'), failing: { status: 403 } });
  expect((await list()).status).toBe(403);
 });
});

describe('optional workflow inputs', () => {
 const fields = declaredInputs(`
on:
  workflow_dispatch:
    inputs:
      flag: { type: boolean }
      count: { type: number }
      target: { type: choice, options: [staging, production] }
      note: { type: string }
`)!;

 it('leaves blank optional inputs for GitHub to resolve', () => {
  expect(validateInputs(fields, { flag: '', count: '', target: '', note: '' })).toEqual({ note: '' });
  expect(validateInputs(fields, {})).toEqual({ note: '' });
 });

 it('still rejects bad values and blank required inputs', () => {
  expect(() => validateInputs(fields, { flag: 'maybe' })).toThrow('Invalid boolean');
  expect(() => validateInputs(fields, { count: 'x' })).toThrow('Invalid number');
  expect(() => validateInputs(fields, { target: 'x' })).toThrow('Invalid choice');
  const required = fields.map((field) => ({ ...field, required: true }));
  expect(() => validateInputs(required, { flag: '' })).toThrow('Invalid input: flag');
 });

 it('does not let a cleared number silently become its default', () => {
  const withDefault = [{ ...fields[1], default: '5' }];
  expect(validateInputs(withDefault, {})).toEqual({ count: '5' });
  expect(() => validateInputs(withDefault, { count: '' })).toThrow('Invalid number');
 });
});

describe('large accounts', () => {
 const issues = Array.from({ length: 100 }, (_, i) => ({ number: i + 1, node_id: `I${i + 1}`, title: 'i' }));
 const pulls = Array.from({ length: 50 }, (_, i) => ({ number: i + 101, node_id: `P${i + 101}`, title: 'p' }));
 const tickets = (graphql: (ids: string[]) => Reply) =>
  mockGitHub((url, init) => {
   if (url.pathname.endsWith('/issues')) return { data: issues };
   if (url.pathname.endsWith('/pulls')) return { data: pulls };
   if (url.pathname === '/graphql') return graphql(JSON.parse(String(init?.body)).variables.ids);
  });
 const nodes = (ids: string[]): Reply => ({
  data: {
   data: {
    nodes: ids.map((id) => ({
     id,
     projectItems: {
      nodes: [
       { project: { title: 'Roadmap' }, fieldValues: { nodes: [{ name: 'Doing', field: { name: 'Status' } }] } },
      ],
     },
    })),
   },
  },
 });
 const load = () => request(app).get('/owner/api/repos/nodets-app/tickets').set('Cookie', session());

 it('shows project status for more than 100 tickets', async () => {
  const sizes: number[] = [];
  tickets((ids) => {
   sizes.push(ids.length);
   return ids.length > 100 ? { data: { errors: [{ type: 'ARGUMENT_LIMIT' }] } } : nodes(ids);
  });
  const { body } = await load();
  expect(sizes).toEqual([100, 50]);
  expect(body.tickets).toHaveLength(150);
  for (const ticket of body.tickets) expect(ticket.projects).toEqual([{ project: 'Roadmap', status: 'Doing' }]);
  expect(body.projectStatusComplete).toBe(true);
 });

 it('says so when some project status could not be loaded', async () => {
  tickets((ids) => (ids[0] === 'I1' ? nodes(ids) : { status: 502 }));
  const { body } = await load();
  expect(body.projectStatusComplete).toBe(false);
  expect(body.tickets[0].projects).toHaveLength(1);
  expect(body.tickets[149].projects).toEqual([]);
 });

 it('lists every repository past the first 100', async () => {
  const names = Array.from({ length: 230 }, (_, i) => `repo-${i}`);
  mockGitHub(() => undefined, names);
  const response = await request(app).get('/owner/api/repos').set('Cookie', session());
  expect(response.body.repositories.map((repo: { name: string }) => repo.name)).toEqual(names);
 });
});
