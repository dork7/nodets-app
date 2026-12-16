import { BrowserContext, Page } from 'playwright-core';

import { BrowserStack, startBrowserStack } from '@/common/__tests__/browser/harness';

import { MockGitHub } from './mockGitHub';

// Sign-in has to be driven by a browser: whether the session cookie survives the
// trip through github.com is decided by the browser's SameSite rules.
let stack: BrowserStack;
let github: MockGitHub;
let context: BrowserContext;
let page: Page;

beforeAll(async () => {
 stack = await startBrowserStack((req, res) => github.handler(req, res));
});
afterAll(() => stack?.stop());

beforeEach(async () => {
 github = new MockGitHub();
 stack.clearLogs();
 context = await stack.browser.newContext({ ignoreHTTPSErrors: true });
 page = await context.newPage();
 page.setDefaultTimeout(15_000);
});
afterEach(() => context.close());

const { ORIGIN } = BrowserStack;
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

  expect(stack.logs()).toContain('/owner/callback');
  expect(stack.logs()).toContain('/owner/api/logout');
  const query = new URL(callbacks[0]).searchParams;
  const secrets = [value, csrf, query.get('code')!, query.get('state')!, ...github.issued, 'fake-client-secret'];
  for (const secret of secrets) {
   expect(secret.length).toBeGreaterThan(10);
   expect(stack.logs().includes(secret), secret).toBe(false);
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
