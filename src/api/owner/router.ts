import { randomBytes } from 'crypto';
import express, { Request, Response } from 'express';
import { z } from 'zod';

import { env } from '@/common/utils/envConfig';
import { logger } from '@/server';

import {
 clearState,
 configured,
 endSession,
 OWNER_ID,
 ownerCsrf,
 ownerToken,
 requireMutation,
 requireOwner,
 sessionFromRequest,
 setSession,
 setState,
 stateFromRequest,
} from './auth';
import { checkedRepo, github, GitHubError, repositories, revokeToken, validateInputs, workflows } from './github';

export const ownerRouter = express.Router();
const repoName = z.string().regex(/^[A-Za-z0-9._-]{1,100}$/);
const refName = z
 .string()
 .min(1)
 .max(200)
 .regex(/^[A-Za-z0-9._/-]+$/)
 .refine((ref) => !ref.includes('..') && !ref.startsWith('/') && !ref.endsWith('/'));
const issueEdit = z
 .object({
  title: z.string().trim().min(1).max(256),
  body: z.string().max(65000),
  labels: z.array(z.string().min(1).max(100)).max(100),
  state: z.enum(['open', 'closed']),
 })
 .strict();
const dispatch = z.object({ ref: refName, inputs: z.record(z.string()) }).strict();

type Handler = (req: Request, res: Response) => Promise<void>;
const run = (handler: Handler) => (req: Request, res: Response) => {
 handler(req, res).catch((error: unknown) => {
  if (error instanceof z.ZodError) return res.status(400).json({ message: 'Invalid request', errors: error.flatten() });
  if (error instanceof GitHubError)
   return res.status(error.status >= 500 ? 502 : error.status).json({ message: error.message });
  logger.error(error, 'Owner dashboard request failed');
  return res.status(500).json({ message: 'Owner dashboard request failed' });
 });
};

ownerRouter.use((_req, res, next) => {
 res.setHeader('Cache-Control', 'no-store');
 res.setHeader('Referrer-Policy', 'no-referrer');
 next();
});

ownerRouter.get(
 '/login',
 run(async (_req, res) => {
  if (!configured()) {
   res.status(503).json({ message: 'Owner dashboard is not configured' });
   return;
  }
  const state = randomBytes(32).toString('base64url');
  setState(res, state);
  const url = new URL('https://github.com/login/oauth/authorize');
  url.searchParams.set('client_id', env.GITHUB_APP_CLIENT_ID);
  url.searchParams.set('redirect_uri', `${env.OWNER_DASHBOARD_ORIGIN}/owner/callback`);
  url.searchParams.set('state', state);
  res.redirect(url.toString());
 })
);

ownerRouter.get(
 '/callback',
 run(async (req, res) => {
  if (!configured()) {
   res.status(503).end();
   return;
  }
  const saved = stateFromRequest(req);
  clearState(res);
  if (
   !saved ||
   saved.expires < Date.now() ||
   typeof req.query.state !== 'string' ||
   saved.state !== req.query.state ||
   typeof req.query.code !== 'string' ||
   req.query.code.length > 256
  ) {
   res.status(403).json({ message: 'Invalid sign-in state' });
   return;
  }
  const tokenResponse = await fetch('https://github.com/login/oauth/access_token', {
   method: 'POST',
   headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
   body: JSON.stringify({
    client_id: env.GITHUB_APP_CLIENT_ID,
    client_secret: env.GITHUB_APP_CLIENT_SECRET,
    code: req.query.code,
    redirect_uri: `${env.OWNER_DASHBOARD_ORIGIN}/owner/callback`,
   }),
  });
  if (!tokenResponse.ok) throw new GitHubError(502, 'GitHub sign-in failed');
  const result = (await tokenResponse.json()) as { access_token?: string; error?: string };
  if (!result.access_token || result.error) throw new GitHubError(403, 'GitHub sign-in failed');
  const user = await github<{ id: number }>(result.access_token, '/user');
  if (user.id !== OWNER_ID) {
   res.status(403).json({ message: 'Owner access only' });
   return;
  }
  setSession(res, result.access_token);
  res.redirect('/owner');
 })
);

ownerRouter.get('/signed-out', (req, res) => {
 res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
 res.render('ownerSignedOut.ejs', { revokeFailed: req.query.github === 'active' });
});

ownerRouter.get('/', (req, res) => {
 if (!configured()) {
  res.status(503).send('Owner dashboard is not configured');
  return;
 }
 if (!sessionFromRequest(req)) {
  res.redirect('/owner/login');
  return;
 }
 const nonce = randomBytes(18).toString('base64url');
 res.setHeader(
  'Content-Security-Policy',
  `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`
 );
 res.render('owner.ejs', { nonce });
});

ownerRouter.use('/api', requireOwner);
ownerRouter.get('/api/session', (_req, res) => res.json({ csrf: ownerCsrf(res) }));
ownerRouter.post(
 '/api/logout',
 requireMutation,
 run(async (_req, res) => {
  // End the session first, so a GitHub failure cannot keep it alive.
  endSession(res);
  let githubRevoked = true;
  try {
   await revokeToken(ownerToken(res));
  } catch (error) {
   githubRevoked = false;
   logger.warn(error, 'GitHub token was not revoked at sign-out');
  }
  res.json({ success: true, githubRevoked });
 })
);
ownerRouter.get(
 '/api/repos',
 run(async (_req, res) => {
  res.json({ repositories: await repositories(ownerToken(res)) });
 })
);
ownerRouter.get(
 '/api/repos/:repo/tickets',
 run(async (req, res) => {
  const repo = await checkedRepo(ownerToken(res), repoName.parse(req.params.repo));
  const token = ownerToken(res);
  const [issues, pulls] = await Promise.all([
   github<Array<Record<string, unknown>>>(
    token,
    `/repos/dork7/${encodeURIComponent(repo.name)}/issues?state=all&per_page=100`
   ),
   github<Array<Record<string, unknown>>>(
    token,
    `/repos/dork7/${encodeURIComponent(repo.name)}/pulls?state=all&per_page=100`
   ),
  ]);
  const tickets: Array<Record<string, unknown> & { kind: string }> = [
   ...issues.filter((issue) => !issue.pull_request).map((issue) => ({ ...issue, kind: 'issue' })),
   ...pulls.map((pr) => ({ ...pr, kind: 'pull' })),
  ];
  // Projects are optional for installations without Projects read access.
  const projects: Record<string, Array<{ project: string; status: string }>> = {};
  const ids = tickets.map((ticket) => ticket.node_id).filter((id): id is string => typeof id === 'string');
  let projectStatusComplete = true;
  // GitHub rejects a nodes() query for more than 100 ids.
  for (let start = 0; start < ids.length; start += 100) {
   try {
    const response = await fetch('https://api.github.com/graphql', {
     method: 'POST',
     headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
     body: JSON.stringify({
      query: `query($ids:[ID!]!){nodes(ids:$ids){... on Issue{id projectItems(first:20){nodes{project{title} fieldValues(first:20){nodes{... on ProjectV2ItemFieldSingleSelectValue{name field{... on ProjectV2FieldCommon{name}}}}}}}} ... on PullRequest{id projectItems(first:20){nodes{project{title} fieldValues(first:20){nodes{... on ProjectV2ItemFieldSingleSelectValue{name field{... on ProjectV2FieldCommon{name}}}}}}}}}}`,
      variables: { ids: ids.slice(start, start + 100) },
     }),
    });
    const data = (await response.json()) as {
     data?: {
      nodes?: Array<{
       id: string;
       projectItems?: {
        nodes: Array<{
         project?: { title: string };
         fieldValues?: { nodes: Array<{ name?: string; field?: { name: string } }> };
        }>;
       };
      }>;
     };
     errors?: unknown[];
    };
    if (!response.ok || data.errors) projectStatusComplete = false;
    // Errors can cover only some tickets, so keep whatever did come back.
    for (const node of data.data?.nodes || []) {
     if (!node) continue;
     projects[node.id] = (node.projectItems?.nodes || []).map((item) => ({
      project: item.project?.title || '',
      status: item.fieldValues?.nodes.find((field) => field.field?.name === 'Status')?.name || '',
     }));
    }
   } catch (error) {
    projectStatusComplete = false;
    logger.warn(error, 'Project status unavailable');
   }
  }
  res.json({
   projectStatusComplete,
   tickets: tickets.map((ticket) => ({
    number: ticket.number,
    node_id: ticket.node_id,
    kind: ticket.kind,
    title: ticket.title,
    body: ticket.body,
    state: ticket.state,
    html_url: ticket.html_url,
    labels: ticket.labels,
    projects: projects[String(ticket.node_id)] || [],
   })),
  });
 })
);
ownerRouter.patch(
 '/api/repos/:repo/issues/:number',
 requireMutation,
 run(async (req, res) => {
  const repo = await checkedRepo(ownerToken(res), repoName.parse(req.params.repo));
  const number = z.coerce.number().int().positive().parse(req.params.number);
  const body = issueEdit.parse(req.body);
  const current = await github<{ pull_request?: unknown }>(
   ownerToken(res),
   `/repos/dork7/${encodeURIComponent(repo.name)}/issues/${number}`
  );
  if (current.pull_request) throw new GitHubError(400, 'Pull requests cannot be edited here');
  const updated = await github<Record<string, unknown>>(
   ownerToken(res),
   `/repos/dork7/${encodeURIComponent(repo.name)}/issues/${number}`,
   { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
  );
  res.json({ issue: updated });
 })
);
ownerRouter.get(
 '/api/repos/:repo/workflows',
 run(async (req, res) => {
  const repo = await checkedRepo(ownerToken(res), repoName.parse(req.params.repo));
  const ref = refName.parse(req.query.ref || repo.default_branch);
  res.json({ ...(await workflows(ownerToken(res), repo.name, ref)), ref });
 })
);
ownerRouter.post(
 '/api/repos/:repo/workflows/:id/dispatch',
 requireMutation,
 run(async (req, res) => {
  const repo = await checkedRepo(ownerToken(res), repoName.parse(req.params.repo));
  const id = z.coerce.number().int().positive().parse(req.params.id);
  const { ref, inputs } = dispatch.parse(req.body);
  const workflow = (await workflows(ownerToken(res), repo.name, ref)).workflows.find((item) => item.id === id);
  if (!workflow) throw new GitHubError(404, 'Dispatchable workflow not found at this ref');
  const validated = validateInputs(workflow.inputs, inputs);
  const result = await github<{ workflow_run_id: number; html_url: string }>(
   ownerToken(res),
   `/repos/dork7/${encodeURIComponent(repo.name)}/actions/workflows/${id}/dispatches`,
   {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref, inputs: validated, return_run_details: true }),
   }
  );
  res.json({ run: { id: result.workflow_run_id, html_url: result.html_url, status: 'queued' } });
 })
);
ownerRouter.get(
 '/api/repos/:repo/runs/:id',
 run(async (req, res) => {
  const repo = await checkedRepo(ownerToken(res), repoName.parse(req.params.repo));
  const id = z.coerce.number().int().positive().parse(req.params.id);
  const run = await github<{ id: number; html_url: string; status: string; conclusion: string | null }>(
   ownerToken(res),
   `/repos/dork7/${encodeURIComponent(repo.name)}/actions/runs/${id}`
  );
  res.json({ run });
 })
);
