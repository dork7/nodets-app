import { ChildProcess, execFileSync, spawn } from 'child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'fs';
import http, { createServer, RequestListener, Server } from 'http';
import https from 'https';
import { AddressInfo } from 'net';
import os from 'os';
import path from 'path';
import { Browser, chromium } from 'playwright-core';

const ENTRY = path.resolve('dist/index.js');

const bind = async (server: Server): Promise<number> => {
 await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
 return (server.address() as AddressInfo).port;
};

/** The production build behind HTTPS, a mock github.com, and a browser that can reach only those. */
export class BrowserStack {
 static readonly ORIGIN = 'https://dashboard.example';

 browser!: Browser;
 /** The app's own address, for checking raw responses. */
 appUrl = '';
 private app?: ChildProcess;
 private output = '';
 private servers: Server[] = [];
 private temp = mkdtempSync(path.join(os.tmpdir(), 'app-browser-'));

 logs = () => this.output;
 clearLogs = () => {
  this.output = '';
 };

 private async listen(server: Server): Promise<number> {
  this.servers.push(server);
  return bind(server);
 }

 async start(onGitHub: RequestListener): Promise<void> {
  if (!existsSync(ENTRY)) throw new Error('Build first: npm run build');
  const [key, cert] = ['key.pem', 'cert.pem'].map((name) => path.join(this.temp, name));
  execFileSync(
   'openssl',
   ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=test', '-keyout', key, '-out', cert],
   { stdio: 'ignore' }
  );
  const tls = { key: readFileSync(key), cert: readFileSync(cert) };

  const apiPort = await this.listen(createServer(onGitHub));
  const githubPort = await this.listen(https.createServer(tls, onGitHub));
  const probe = createServer();
  const appPort = await bind(probe);
  await new Promise((resolve) => probe.close(resolve));
  this.appUrl = `http://127.0.0.1:${appPort}`;
  const dashboardPort = await this.listen(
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

  const { ORIGIN } = BrowserStack;
  const mongo = 'mongodb://127.0.0.1:1/fake';
  const app = spawn(process.execPath, ['--require', path.join(__dirname, 'preload.cjs'), ENTRY], {
   cwd: this.temp,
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
    MONGO_URI: mongo,
    MONGO_URI_LOCAL: mongo,
    MONGO_URI_TESTS: mongo,
    MONGO_URI_TESTS_LOCAL: mongo,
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
  this.app = app;
  app.stdout!.on('data', (data) => (this.output += data));
  app.stderr!.on('data', (data) => (this.output += data));

  const deadline = Date.now() + 170_000;
  for (;;) {
   const up = await fetch(`${this.appUrl}/v1/health-check`).then(
    (response) => response.ok,
    () => false
   );
   if (up) break;
   if (app.exitCode !== null || Date.now() > deadline) throw new Error(`The app did not start:\n${this.output}`);
   await new Promise((resolve) => setTimeout(resolve, 200));
  }

  this.browser = await chromium.launch({
   // Use an installed browser with CHROME_PATH, or run `npx playwright-core install chromium`.
   executablePath: process.env.CHROME_PATH || undefined,
   args: [
    `--host-resolver-rules=MAP github.com 127.0.0.1:${githubPort},MAP dashboard.example 127.0.0.1:${dashboardPort}`,
   ],
  });
 }

 async stop(): Promise<void> {
  await this.browser?.close();
  this.app?.kill('SIGKILL');
  this.servers.forEach((server) => server.close());
  rmSync(this.temp, { recursive: true, force: true });
 }
}

export const startBrowserStack = async (onGitHub: RequestListener): Promise<BrowserStack> => {
 const stack = new BrowserStack();
 try {
  await stack.start(onGitHub);
 } catch (error) {
  await stack.stop();
  throw error;
 }
 return stack;
};
