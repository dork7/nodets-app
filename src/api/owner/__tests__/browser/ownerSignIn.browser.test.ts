import { ChildProcess, execFileSync, spawn } from 'child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'fs';
import http, { createServer, Server } from 'http';
import https from 'https';
import { AddressInfo } from 'net';
import os from 'os';
import path from 'path';
import { Browser, BrowserContext, chromium, Page } from 'playwright-core';

import { MockGitHub } from './mockGitHub';

// Sign-in has to be driven by a browser: whether the session cookie survives the
// trip through github.com is decided by the browser's SameSite rules.
const ORIGIN = 'https://dashboard.example';
const ENTRY = path.resolve('dist/index.js');

let github: MockGitHub;
let app: ChildProcess;
let browser: Browser;
let context: BrowserContext;
let page: Page;
let logs = '';
const servers: Server[] = [];
const temp = mkdtempSync(path.join(os.tmpdir(), 'owner-browser-'));

const listen = async (server: Server): Promise<number> => {
 servers.push(server);
 await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
 return (server.address() as AddressInfo).port;
};
const freePort = async (): Promise<number> => {
 const server = createServer();
 await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
 const { port } = server.address() as AddressInfo;
 await new Promise((resolve) => server.close(resolve));
 return port;
};

beforeAll(async () => {
 if (!existsSync(ENTRY)) throw new Error('Build first: npm run build');
 const [key, cert] = ['key.pem', 'cert.pem'].map((name) => path.join(temp, name));
 execFileSync(
  'openssl',
  ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=test', '-keyout', key, '-out', cert],
  { stdio: 'ignore' }
 );
 const tls = { key: readFileSync(key), cert: readFileSync(cert) };

 const onGitHub: http.RequestListener = (req, res) => github.handler(req, res);
 const apiPort = await listen(createServer(onGitHub));
 const githubPort = await listen(https.createServer(tls, onGitHub));
 const appPort = await freePort();
 const dashboardPort = await listen(
  https.createServer(tls, (req, res) => {
   const upstream = http.request(
    { host: '127.0.0.1', port: appPort, path: req.url, method: req.method, headers: req.headers },
    (reply) => {
     res.writeHead(reply.statusCode!, reply.headers);
     reply.pipe(res);
    }
   );
   upstream.on('error', () => res.writeHead(502).end());
   req.pipe(upstream);
  })
 );

 app = spawn(process.execPath, ['--require', path.join(__dirname, 'preload.cjs'), ENTRY], {
  cwd: temp,
  env: {
   PATH: process.env.PATH,
   NODE_ENV: 'production',
   ENV: 'production',
   HOST: '127.0.0.1',
   PORT: String(appPort),
   BASE_URL: ORIGIN,
   CORS_ORIGIN: ORIGIN,
   API_VERSION: 'v1',
   CLIENT_ID: 'fake',
   PRODUCTS_API: 'http://127.0.0.1:1',
   COMMON_RATE_LIMIT_MAX_REQUESTS: '1000',
   COMMON_RATE_LIMIT_WINDOW_MS: '1000',
   MONGO_URI: 'mongodb://127.0.0.1:1/fake',
   MONGO_URI_LOCAL: 'mongodb://127.0.0.1:1/fake',
   MONGO_URI_TESTS: 'mongodb://127.0.0.1:1/fake',
   MONGO_URI_TESTS_LOCAL: 'mongodb://127.0.0.1:1/fake',
   REDIS_HOST: '127.0.0.1',
   REDIS_PORT: '1',
   KAFKA_BROKER: '127.0.0.1:1',
   SLACK_TOKEN: 'fake',
   SLACK_CHANNEL: 'fake',
   OPENAI_API_KEY: 'fake',
   MINIO_ENDPOINT: '127.0.0.1',
   MINIO_PORT: '1',
   MINIO_ACCESS_KEY: 'fake',
   MINIO_SECRET_KEY: 'fake',
   GITHUB_APP_CLIENT_ID: 'fake-client-id',
   GITHUB_APP_CLIENT_SECRET: 'fake-client-secret',
   OWNER_SESSION_SECRET: 'fake-session-secret-'.repeat(3),
   OWNER_DASHBOARD_ORIGIN: ORIGIN,
   MOCK_GITHUB_URL: `http://127.0.0.1:${apiPort}`,
  },
 });
 app.stdout!.on('data', (data) => (logs += data));
 app.stderr!.on('data', (data) => (logs += data));

 const deadline = Date.now() + 170_000;
 for (;;) {
  const up = await fetch(`http://127.0.0.1:${appPort}/v1/health-check`).then(
   (response) => response.ok,
   () => false
  );
  if (up) break;
  if (app.exitCode !== null || Date.now() > deadline) throw new Error(`The app did not start:\n${logs}`);
  await new Promise((resolve) => setTimeout(resolve, 200));
 }

 browser = await chromium.launch({
  // Use an installed browser with CHROME_PATH, or run `npx playwright-core install chromium`.
  executablePath: process.env.CHROME_PATH || undefined,
  args: [
   `--host-resolver-rules=MAP github.com 127.0.0.1:${githubPort},MAP dashboard.example 127.0.0.1:${dashboardPort}`,
  ],
 });
});

afterAll(async () => {
 await browser?.close();
 app?.kill('SIGKILL');
 servers.forEach((server) => server.close());
 rmSync(temp, { recursive: true, force: true });
});

beforeEach(async () => {
 github = new MockGitHub();
 logs = '';
 context = await browser.newContext({ ignoreHTTPSErrors: true });
 page = await context.newPage();
 page.setDefaultTimeout(15_000);
});
afterEach(() => context.close());

const signIn = async () => {
 const callbacks: string[] = [];
 page.on('request', (request) => {
  if (new URL(request.url()).pathname === '/owner/callback') callbacks.push(request.url());
 });
 await page.goto(`${ORIGIN}/owner`);
 expect(new URL(page.url()).hostname).toBe('github.com');
 await page.click('#authorize');
 await page.getByText('1 dispatchable workflows').waitFor();
 return callbacks;
};
const sessionCookie = async () =>
 (await context.cookies(ORIGIN)).find((cookie) => cookie.name === '__Host-owner_session')!;

describe('owner sign-in in a browser', () => {
 it.each(['redirect', 'page'] as const)('reaches the dashboard once when GitHub returns with a %s', async (mode) => {
  github.returnWith = mode;
  const callbacks = await signIn();
  expect(page.url()).toBe(`${ORIGIN}/owner`);
  expect(callbacks).toHaveLength(1);
  expect(github.authorizeVisits).toBe(1);
  expect(await page.locator('#repo option').allTextContents()).toEqual(['alpha', 'beta (private)', 'broken']);
  expect(await sessionCookie()).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Lax' });
 });

 it('refuses another GitHub account without creating a session', async () => {
  github.userId = 42;
  await page.goto(`${ORIGIN}/owner`);
  await page.click('#authorize');
  await page.getByText('Owner access only').waitFor();
  expect(await sessionCookie()).toBeUndefined();
 });

 it('stays signed out, and a copied cookie stops working', async () => {
  await signIn();
  const { value } = await sessionCookie();
  await page.click('#logout');
  await page.getByText('You are signed out').waitFor();
  await page.waitForLoadState('networkidle');
  expect(page.url()).toBe(`${ORIGIN}/owner/signed-out`);
  expect(github.authorizeVisits).toBe(1);
  expect(github.revoked).toEqual(github.issued);
  expect(await sessionCookie()).toBeUndefined();

  await context.addCookies([
   { name: '__Host-owner_session', value, url: ORIGIN, secure: true, httpOnly: true, sameSite: 'Lax' },
  ]);
  expect((await page.goto(`${ORIGIN}/owner/api/session`))!.status()).toBe(401);
 });

 it('writes no credentials to the production log', async () => {
  const callbacks = await signIn();
  const { value } = await sessionCookie();
  const { csrf } = await page.evaluate(() => fetch('/owner/api/session').then((response) => response.json()));
  await page.click('#logout');
  await page.getByText('You are signed out').waitFor();

  expect(logs).toContain('/owner/callback');
  expect(logs).toContain('/owner/api/logout');
  const query = new URL(callbacks[0]).searchParams;
  const secrets = [value, csrf, query.get('code')!, query.get('state')!, ...github.issued, 'fake-client-secret'];
  for (const secret of secrets) {
   expect(secret.length).toBeGreaterThan(10);
   expect(logs.includes(secret), secret).toBe(false);
  }
 });
});

describe('owner workflows in a browser', () => {
 it('runs a workflow without its optional boolean', async () => {
  await signIn();
  await page.getByText('skipped elsewhere (not at this branch or tag)').waitFor();
  const flag = page.locator('[data-input=dry_run]');
  expect(await flag.locator('option').allTextContents()).toEqual(['Not set', 'true', 'false']);
  await page.click('#dispatch');
  await page.getByText('Run #77: queued').waitFor();
  expect(github.dispatched).toEqual([{ ref: 'main', inputs: { target: 'staging' }, return_run_details: true }]);
 });

 it('clears the previous repository, including its editor, when loading the next one fails', async () => {
  await signIn();
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.selectOption('#repo', 'broken');
  await page.getByText('GitHub request failed (404)').waitFor();
  expect(await page.locator('#workflow option').count()).toBe(0);
  expect(await page.locator('[data-input]').count()).toBe(0);
  expect(await page.locator('#editor').isVisible()).toBe(false);
 });
});
