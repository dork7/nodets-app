import YAML from 'yaml';

import { env } from '@/common/utils/envConfig';

export class GitHubError extends Error {
 constructor(
  public status: number,
  message: string
 ) {
  super(message);
 }
}

export async function github<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
 const response = await fetch(`https://api.github.com${path}`, {
  ...init,
  headers: {
   Accept: 'application/vnd.github+json',
   Authorization: `Bearer ${token}`,
   'X-GitHub-Api-Version': '2022-11-28',
   ...init.headers,
  },
 });
 if (!response.ok) throw new GitHubError(response.status, `GitHub request failed (${response.status})`);
 if (response.status === 204) return undefined as T;
 return response.json() as Promise<T>;
}

/** Reads every page of a list endpoint that returns `{ [key]: items }`. */
async function allPages<T>(token: string, path: string, key: string): Promise<T[]> {
 const items: T[] = [];
 for (let page = 1; ; page++) {
  const batch = (await github<Record<string, T[]>>(token, `${path}?per_page=100&page=${page}`))[key];
  items.push(...batch);
  if (batch.length < 100) return items;
 }
}

/** Ends this one token. The owner's authorization of the app itself is left alone. */
export async function revokeToken(token: string): Promise<void> {
 const basic = Buffer.from(`${env.GITHUB_APP_CLIENT_ID}:${env.GITHUB_APP_CLIENT_SECRET}`).toString('base64');
 await github<void>(token, `/applications/${encodeURIComponent(env.GITHUB_APP_CLIENT_ID)}/token`, {
  method: 'DELETE',
  headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ access_token: token }),
 });
}

type Repository = { name: string; full_name: string; private: boolean; default_branch: string };

export async function repositories(token: string): Promise<Repository[]> {
 const installations = await allPages<{ id: number; account: { login: string; id: number } }>(
  token,
  '/user/installations',
  'installations'
 );
 const own = installations.filter(
  (installation) => installation.account.id === 54894721 && installation.account.login.toLowerCase() === 'dork7'
 );
 const pages = await Promise.all(
  own.map((installation) =>
   allPages<Repository>(token, `/user/installations/${installation.id}/repositories`, 'repositories')
  )
 );
 return pages.flat().filter((repo) => repo.full_name.toLowerCase() === `dork7/${repo.name.toLowerCase()}`);
}

export async function checkedRepo(
 token: string,
 name: string
): Promise<{ name: string; full_name: string; default_branch: string }> {
 if (!/^[A-Za-z0-9._-]{1,100}$/.test(name)) throw new GitHubError(400, 'Invalid repository name');
 const repo = (await repositories(token)).find((item) => item.name.toLowerCase() === name.toLowerCase());
 if (!repo) throw new GitHubError(404, 'Repository is not available to this app');
 return repo;
}

export type WorkflowInput = {
 name: string;
 description: string;
 required: boolean;
 default: string;
 type: string;
 options: string[];
};
export type Workflow = { id: number; name: string; path: string; inputs: WorkflowInput[] };
export type SkippedWorkflow = { name: string; reason: string };

export function declaredInputs(source: string): WorkflowInput[] | null {
 const doc = YAML.parse(source) as Record<string, unknown>;
 if (!doc || typeof doc !== 'object') return null;
 if (doc.on === 'workflow_dispatch' || (Array.isArray(doc.on) && doc.on.includes('workflow_dispatch'))) return [];
 const trigger =
  doc?.on && typeof doc.on === 'object' ? (doc.on as Record<string, unknown>).workflow_dispatch : undefined;
 if (trigger === undefined) return null;
 const raw = trigger && typeof trigger === 'object' ? (trigger as Record<string, unknown>).inputs : undefined;
 if (!raw || typeof raw !== 'object') return [];
 return Object.entries(raw as Record<string, unknown>).map(([name, value]) => {
  const spec = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  return {
   name,
   description: String(spec.description || ''),
   required: spec.required === true,
   default: String(spec.default ?? ''),
   type: String(spec.type || 'string'),
   options: Array.isArray(spec.options) ? spec.options.map(String) : [],
  };
 });
}

export async function workflows(
 token: string,
 repo: string,
 ref: string
): Promise<{ workflows: Workflow[]; skipped: SkippedWorkflow[] }> {
 const listing = await allPages<{ id: number; name: string; path: string; state: string }>(
  token,
  `/repos/dork7/${encodeURIComponent(repo)}/actions/workflows`,
  'workflows'
 );
 const active = listing.filter(
  (workflow) => workflow.state === 'active' && /^\.github\/workflows\/[^/]+\.ya?ml$/.test(workflow.path)
 );
 const skipped: SkippedWorkflow[] = [];
 const result = await Promise.all(
  active.map(async ({ id, name, path }) => {
   let file: { content: string; encoding: string };
   try {
    file = await github(
     token,
     `/repos/dork7/${encodeURIComponent(repo)}/contents/${path}?ref=${encodeURIComponent(ref)}`
    );
   } catch (error) {
    // GitHub lists workflows from every branch, so a file can be absent at this ref.
    if (!(error instanceof GitHubError) || error.status !== 404) throw error;
    skipped.push({ name, reason: 'not at this branch or tag' });
    return null;
   }
   try {
    if (file.encoding !== 'base64') throw new Error('Unsupported encoding');
    const inputs = declaredInputs(Buffer.from(file.content, 'base64').toString('utf8'));
    return inputs ? { id, name, path, inputs } : null;
   } catch {
    skipped.push({ name, reason: 'file could not be read' });
    return null;
   }
  })
 );
 return { workflows: result.filter((workflow): workflow is Workflow => workflow !== null), skipped };
}

export function validateInputs(declared: WorkflowInput[], submitted: unknown): Record<string, string> {
 if (declared.length > 25) throw new GitHubError(400, 'Too many workflow inputs');
 if (!submitted || typeof submitted !== 'object' || Array.isArray(submitted))
  throw new GitHubError(400, 'Inputs must be an object');
 const values = submitted as Record<string, unknown>;
 if (Object.keys(values).some((name) => !declared.some((input) => input.name === name)))
  throw new GitHubError(400, 'Unknown workflow input');
 const result: Record<string, string> = {};
 for (const input of declared) {
  const value = values[input.name] ?? input.default;
  if (typeof value !== 'string' || value.length > 10000 || (input.required && !value))
   throw new GitHubError(400, `Invalid input: ${input.name}`);
  // An optional input with no default can be left out. String stays '' because that is its value.
  const typed = ['choice', 'boolean', 'number', 'environment'].includes(input.type);
  if (typed && !value && !input.required && !input.default) continue;
  if (input.type === 'choice' && !input.options.includes(value))
   throw new GitHubError(400, `Invalid choice: ${input.name}`);
  if (input.type === 'boolean' && value !== 'true' && value !== 'false')
   throw new GitHubError(400, `Invalid boolean: ${input.name}`);
  if (input.type === 'number' && (!value.trim() || !Number.isFinite(Number(value))))
   throw new GitHubError(400, `Invalid number: ${input.name}`);
  result[input.name] = value;
 }
 return result;
}
