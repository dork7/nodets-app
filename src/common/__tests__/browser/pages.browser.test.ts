import { BrowserContext, Page, WebSocketRoute } from 'playwright-core';

import { BrowserStack, startBrowserStack } from './harness';

const { ORIGIN } = BrowserStack;
const MARKUP = 'Use <b>bold</b> & "quotes" here';

let stack: BrowserStack;
let context: BrowserContext;
let page: Page;
let problems: string[];

beforeAll(async () => {
 stack = await startBrowserStack((_req, res) => res.writeHead(404).end());
});
afterAll(() => stack?.stop());

beforeEach(async () => {
 context = await stack.browser.newContext({ ignoreHTTPSErrors: true });
 page = await context.newPage();
 page.setDefaultTimeout(15_000);
 problems = [];
 page.on('pageerror', (error) => problems.push(error.message));
 page.on('console', (message) => {
  if (/Content Security Policy/i.test(message.text())) problems.push(message.text());
 });
});
afterEach(async () => {
 await context.close();
 expect(problems).toEqual([]);
});

/** Answers a page's API calls, which would otherwise need MongoDB. */
const reply = (path: string | RegExp, responseObject: unknown) =>
 page.route(typeof path === 'string' ? `${ORIGIN}${path}` : path, (route) =>
  route.fulfill({ json: { success: true, message: 'ok', responseObject, statusCode: 200 } })
 );

describe('page script policy', () => {
 it.each(['/chatAI', '/goals', '/v1/monitor/dashboard', '/v1/taskPlanner/dashboard'])(
  '%s uses a new nonce for every response',
  async (path) => {
   const load = async () => {
    const response = await fetch(`${stack.appUrl}${path}`);
    expect(response.status).toBe(200);
    const policy = response.headers.get('content-security-policy')!;
    const scriptPolicy = policy.split('; ').find((part) => part.startsWith('script-src'))!;
    const nonce = /^script-src 'nonce-([\w-]{22,})'$/.exec(scriptPolicy)?.[1];
    expect(nonce, scriptPolicy).toBeTruthy();
    expect(response.headers.get('cache-control')).toBe('no-store');
    const scripts = (await response.text()).match(/<script\b[^>]*>/g)!;
    for (const script of scripts) expect(script).toContain(`nonce="${nonce}"`);
    return nonce;
   };
   expect(await load()).not.toBe(await load());
  }
 );
});

describe('chat page', () => {
 let server: WebSocketRoute;
 let sent: Array<{ method: string; params: { prompt: string } }>;

 const send = (type: string, extra = {}) => server.send(JSON.stringify({ sender: 'AI', type, ...extra }));
 const answer = (...chunks: string[]) => {
  send('stream_start');
  chunks.forEach((content) => send('stream_continue', { aiResponse: { content } }));
  send('stream_end', { tokenUsage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 } });
 };

 beforeEach(async () => {
  sent = [];
  await page.addInitScript(() => localStorage.setItem('chatRAG', 'false'));
  await page.routeWebSocket(/\/ws\/chatAI$/, (socket) => {
   server = socket;
   socket.onMessage((message) => sent.push(JSON.parse(String(message))));
  });
  await page.route(`${ORIGIN}/chatModels*`, (route) =>
   route.fulfill({ json: { models: [{ value: 'model<i>1</i>"a', label: 'Model <i>one</i>' }] } })
  );
  await reply(/\/v1\/aiUtils\//, []);
  await reply('/v1/aiProviders', [{ name: 'provider <i>one</i>' }]);
  await reply('/v1/fs-util/files', [
   { id: 'f1', name: 'notes <i>draft</i>.txt', folder: 'rag-files', size: 5, url: '/v1/fs-util/f1', ingested: false },
  ]);
  await page.goto(`${ORIGIN}/chatAI`);
  await page.getByText('Connected to chat server.').waitFor();
 });

 it('sends a message and shows a streamed, formatted answer', async () => {
  await page.fill('#input', 'Hello there');
  await page.click('#send');
  await page.locator('.message.user', { hasText: 'Hello there' }).waitFor();
  expect(sent[0]).toMatchObject({ method: 'chatAI', params: { prompt: 'Hello there' } });

  answer(
   '**Strong** and *soft* with `code`, see [docs](https://example.com/a?b=1&c=2)\n',
   '```\nif (a < b && c > d) {}\n```\n',
   '| Name | Count |\n| --- | ---: |\n| one<br>two | 2 |\n'
  );
  const message = page.locator('.message.ai .message-content').last();
  await page.getByText('7', { exact: true }).waitFor();
  expect(await message.locator('strong').allTextContents()).toEqual(['AI:', 'Strong']);
  expect(await message.locator('em').textContent()).toBe('soft');
  expect(await message.locator('code').allTextContents()).toEqual(['code', 'if (a < b && c > d) {}']);
  expect(await message.locator('a').getAttribute('href')).toBe('https://example.com/a?b=1&c=2');
  expect(await message.locator('td').first().innerText()).toBe('one\ntwo');
  expect(
   await message
    .locator('td')
    .last()
    .evaluate((cell) => cell.style.textAlign)
  ).toBe('right');
 });

 it('shows markup in messages as text', async () => {
  await page.fill('#input', MARKUP);
  await page.click('#send');
  const own = page.locator('.message.user').last();
  await own.waitFor();
  expect(await own.textContent()).toContain(MARKUP);

  answer(MARKUP, `\n\n| ${MARKUP} |\n| --- |\n| ${MARKUP} |\n\n[label](data:text/plain,hello)`);
  const message = page.locator('.message.ai .message-content').last();
  await message.locator('td').waitFor();
  expect(await message.locator('th').textContent()).toBe(MARKUP);
  expect(await message.locator('td').textContent()).toBe(MARKUP);
  expect(await message.textContent()).toContain('[label](data:text/plain,hello)');
  expect(await message.locator('a').count()).toBe(0);
  expect(await page.locator('#messages b').count()).toBe(0);
  expect(await page.locator('.message.ai').last().getAttribute('data-copy-text')).toContain(MARKUP);
 });

 it('shows markup in file, model and provider names as text, and keeps them usable', async () => {
  expect(await page.locator('#rag-content .rag-file-name').textContent()).toBe('notes <i>draft</i>.txt');
  const model = page.locator('#model-selector .model-btn');
  expect((await model.textContent())!.trim()).toBe('Model <i>one</i>');
  expect(await model.getAttribute('data-model')).toBe('model<i>1</i>"a');
  expect(await page.locator('#provider-selector').inputValue()).toBe('provider <i>one</i>');
  expect(await page.locator('#model-selector i, #rag-content i').count()).toBe(0);

  await page.setInputFiles('#file-input', {
   name: 'a<i>b<i>.exe',
   mimeType: 'application/x-test',
   buffer: Buffer.from('x'),
  });
  const notice = page.locator('.message.system', { hasText: 'is not a supported file' });
  expect(await notice.textContent()).toContain('"a<i>b<i>.exe"');
  expect(await notice.locator('i').count()).toBe(0);
 });
});

describe('other pages', () => {
 it('goals shows titles as text and links only to web addresses', async () => {
  const topic = (title: string, url: string) => ({ name: MARKUP, course: { title, url }, estimatedHours: 1 });
  await reply('/v1/goals', [
   {
    id: 'g1',
    title: MARKUP,
    targetDeadline: null,
    topics: [topic('Web', 'https://example.com/v'), topic('Other', 'data:text/plain,hello')],
    log: [],
    derived: { totalEstimatedHours: 2, totalLoggedHours: 1, remainingHours: 1, status: 'in-progress' },
   },
  ]);
  await page.goto(`${ORIGIN}/goals`);
  expect(await page.locator('.goal-title').textContent()).toBe(MARKUP);
  await page.click('[data-action=toggle]');
  await page.locator('.topic-item').first().waitFor();
  const links = page.locator('.topic-course a');
  expect(await links.evaluateAll((all) => all.map((a) => a.getAttribute('href')))).toEqual(['https://example.com/v']);
  expect(await page.locator('.topic-course').last().textContent()).toContain('Other');
 });

 it('task planner shows names as text', async () => {
  await reply(/\/v1\/settings\/(resources|tags)$/, [{ id: '1', name: MARKUP }]);
  await reply('/v1/taskPlanner', [
   {
    id: '1',
    projectName: MARKUP,
    resources: [MARKUP],
    tags: [],
    priority: 'High',
    status: 'Done',
    progress: 5,
    startDate: '2026-01-01',
    endDate: '2026-02-01',
   },
  ]);
  await page.goto(`${ORIGIN}/v1/taskPlanner/dashboard`);
  await page.locator('#projects-table-body .chip').waitFor();
  expect(await page.locator('#projects-table-body td').first().textContent()).toBe(MARKUP);
  expect(await page.locator('.timeline-row b').count()).toBe(0);
 });

 it('monitor loads its chart library and shows prompts as text', async () => {
  // The real library comes from a CDN; an empty stand-in keeps the test offline.
  await page.route('https://cdn.jsdelivr.net/**', (route) => route.abort());
  await page.addInitScript(() =>
   Object.assign(window, {
    Chart: class {
     destroy() {}
    },
   })
  );
  await reply('/v1/monitor/logs', [
   { id: 'l1', status: 'SUCCESS', prompt: MARKUP, durationMs: 5, timestamp: '2026-01-01T00:00:00Z' },
  ]);
  await reply('/v1/monitor/models', { reachable: true, models: [] });
  await reply('/v1/monitor/stats', []);
  await page.goto(`${ORIGIN}/v1/monitor/dashboard`);
  expect(await page.locator('.prompt-preview').textContent()).toBe(MARKUP);
  expect(await page.locator('#total-calls').textContent()).toBe('1');
 });
});
