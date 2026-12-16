import { IncomingMessage, RequestListener, ServerResponse } from 'http';

const OWNER_ID = 54894721;

const yaml = {
 deploy: `on:
  workflow_dispatch:
    inputs:
      dry_run: { type: boolean, description: Optional flag }
      target: { type: choice, options: [staging, production], default: staging }
`,
 push: 'on: push',
};
const base64 = (text: string) => ({ encoding: 'base64', content: Buffer.from(text).toString('base64') });

/** A small GitHub: the sign-in pages the browser visits and the API the server calls. */
export class MockGitHub {
 userId = OWNER_ID;
 /** GitHub may answer Authorize with a redirect or with a page that then navigates. */
 returnWith: 'redirect' | 'page' = 'redirect';
 authorized = false;
 authorizeVisits = 0;
 revoked: string[] = [];
 dispatched: unknown[] = [];
 issued: string[] = [];

 handler: RequestListener = (req, res) => {
  void this.route(req, res);
 };

 private sendBack(url: URL, res: ServerResponse) {
  const target = new URL(url.searchParams.get('redirect_uri')!);
  target.searchParams.set('code', `fake-oauth-code-${this.issued.length}`);
  target.searchParams.set('state', url.searchParams.get('state')!);
  if (this.returnWith === 'redirect') {
   res.writeHead(302, { Location: target.href }).end();
   return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(`<p>Redirecting</p><script>location.href=${JSON.stringify(target.href)}</script>`);
 }

 private async route(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url!, 'https://github.com');
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString();
  const json = (data: unknown, status = 200) =>
   res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));

  if (url.pathname === '/login/oauth/authorize') {
   this.authorizeVisits++;
   // Like GitHub, only ask the first time.
   if (this.authorized) return this.sendBack(url, res);
   res.writeHead(200, { 'Content-Type': 'text/html' });
   return res.end(
    `<h1>Mock GitHub</h1><a id="authorize" href="/mock/approve${url.search.replace(/&/g, '&amp;')}">Authorize</a>`
   );
  }
  if (url.pathname === '/mock/approve') {
   this.authorized = true;
   return this.sendBack(url, res);
  }
  if (url.pathname === '/login/oauth/access_token') {
   const token = `ghu_fake_token_${this.issued.length}`;
   this.issued.push(token);
   return json({ access_token: token });
  }
  if (req.method === 'DELETE' && /^\/applications\/[^/]+\/token$/.test(url.pathname)) {
   this.revoked.push(JSON.parse(text).access_token);
   return res.writeHead(204).end();
  }

  const token = (req.headers.authorization ?? '').replace('Bearer ', '');
  if (!this.issued.includes(token) || this.revoked.includes(token)) return json({ message: 'Bad credentials' }, 401);
  const path = url.pathname.replace('/repos/dork7/', '');
  switch (path) {
   case '/user':
    return json({ id: this.userId });
   case '/user/installations':
    return json({ installations: [{ id: 1, account: { id: OWNER_ID, login: 'dork7' } }] });
   case '/user/installations/1/repositories':
    return json({
     repositories: ['alpha', 'beta', 'broken'].map((name) => ({
      name,
      full_name: `dork7/${name}`,
      private: name === 'beta',
      default_branch: 'main',
     })),
    });
   case 'alpha/issues':
   case 'beta/issues':
   case 'broken/issues':
    return json([
     { number: 1, node_id: 'I1', title: `${path} one`, state: 'open', html_url: 'https://github.com/x', labels: [] },
    ]);
   case 'alpha/pulls':
   case 'beta/pulls':
   case 'broken/pulls':
    return json([]);
   case '/graphql':
    return json({ data: { nodes: [] } });
   case 'alpha/actions/workflows':
   case 'beta/actions/workflows':
    return json({
     workflows: ['deploy', 'push', 'elsewhere'].map((name, index) => ({
      id: index + 1,
      name,
      path: `.github/workflows/${name}.yml`,
      state: 'active',
     })),
    });
   case 'alpha/contents/.github/workflows/deploy.yml':
   case 'beta/contents/.github/workflows/deploy.yml':
    return json(base64(yaml.deploy));
   case 'alpha/contents/.github/workflows/push.yml':
   case 'beta/contents/.github/workflows/push.yml':
    return json(base64(yaml.push));
   case 'alpha/actions/workflows/1/dispatches':
    this.dispatched.push(JSON.parse(text));
    return json({ workflow_run_id: 77, html_url: 'https://github.com/dork7/alpha/actions/runs/77' });
   default:
    return json({ message: 'Not Found' }, 404);
  }
 }
}
