import YAML from 'yaml';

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

export async function repositories(
 token: string
): Promise<Array<{ name: string; full_name: string; private: boolean; default_branch: string }>> {
 const installations = await github<{ installations: Array<{ id: number; account: { login: string; id: number } }> }>(
  token,
  '/user/installations?per_page=100'
 );
 const own = installations.installations.filter(
  (installation) => installation.account.id === 54894721 && installation.account.login.toLowerCase() === 'dork7'
 );
 const pages = await Promise.all(
  own.map((installation) =>
   github<{ repositories: Array<{ name: string; full_name: string; private: boolean; default_branch: string }> }>(
    token,
    `/user/installations/${installation.id}/repositories?per_page=100`
   )
  )
 );
 return pages
  .flatMap((page) => page.repositories)
  .filter((repo) => repo.full_name.toLowerCase() === `dork7/${repo.name.toLowerCase()}`);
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

export async function workflows(token: string, repo: string, ref: string): Promise<Workflow[]> {
 const listing = await github<{ workflows: Array<{ id: number; name: string; path: string; state: string }> }>(
  token,
  `/repos/dork7/${encodeURIComponent(repo)}/actions/workflows?per_page=100`
 );
 const active = listing.workflows.filter(
  (workflow) => workflow.state === 'active' && /^\.github\/workflows\/[^/]+\.ya?ml$/.test(workflow.path)
 );
 const result = await Promise.all(
  active.map(async (workflow) => {
   const file = await github<{ content: string; encoding: string }>(
    token,
    `/repos/dork7/${encodeURIComponent(repo)}/contents/${workflow.path}?ref=${encodeURIComponent(ref)}`
   );
   if (file.encoding !== 'base64') return null;
   const inputs = declaredInputs(Buffer.from(file.content, 'base64').toString('utf8'));
   return inputs ? { id: workflow.id, name: workflow.name, path: workflow.path, inputs } : null;
  })
 );
 return result.filter((workflow): workflow is Workflow => workflow !== null);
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
