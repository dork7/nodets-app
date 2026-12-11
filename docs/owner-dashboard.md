# Owner ticket dashboard setup

The dashboard is at `/owner`. It is disabled until every variable below is configured. Only GitHub user ID `54894721` can complete sign-in. The GitHub App must be installed on the dork7 account and on the private repositories the owner wants to see. No GitHub token is stored in the repository or sent to page JavaScript. The server keeps the user access token in an authenticated, encrypted, HttpOnly, Secure, SameSite cookie for one hour. Mutations also require an exact Origin and CSRF token.

## GitHub App

Create a GitHub App owned by dork7. Set the homepage to the deployment URL, enable **Request user authorization (OAuth) during installation**, and set the callback URL to `https://YOUR_DOMAIN/owner/callback`. Use the web application flow. Set repository permissions to **Metadata: read**, **Issues: read and write**, **Pull requests: read**, **Actions: read and write**, and **Contents: read** (to inspect workflow declarations). Set account Projects permission to **read** if project status should appear. Install the app on the dork7 account with access to the desired repositories; choose all repositories if newly created private repositories should appear automatically. Copy the app's **Client ID** and generate a **Client secret**. No app private key or installation token is needed.

## Vercel

Connect `dork7/nodets-app` to a Vercel project. The fixed `vercel.json` uses Vercel's native `src/server.ts` Express detection; the module exports `app` as default. Set these encrypted environment variables for Production (and Preview if needed):

- `GITHUB_APP_CLIENT_ID`: GitHub App client ID.
- `GITHUB_APP_CLIENT_SECRET`: GitHub App client secret.
- `OWNER_SESSION_SECRET`: at least 32 cryptographically random characters; for example, `openssl rand -hex 32`. Keep this stable across deployments; rotating it logs out existing sessions.
- `OWNER_DASHBOARD_ORIGIN`: exact HTTPS origin, such as `https://YOUR_DOMAIN`, with no trailing slash.

Also configure the existing application variables in `.env.template`, especially `MONGO_URI` and AI provider settings, for the current app. Set `NODE_ENV=production`, `ENV=production`, and an appropriate `CORS_ORIGIN`. Configure the GitHub App callback for the exact deployed origin. Preview deployments require their own matching callback URL and origin; avoid enabling owner sign-in on arbitrary preview domains.

The Vercel function serves HTTP; the app's WebSocket chat depends on a persistent server and should remain on its existing WebSocket-capable deployment. Verify `/owner` redirects to GitHub, sign in as user ID 54894721, and check private repository access only after the app is installed. Run dispatches only when intentionally testing a real workflow. No real issue changes or workflow dispatches were made during automated tests.

The issue list shows up to 100 issues and 100 pull requests per repository. Project status is read through GraphQL when the app has Projects permission; a missing permission leaves the status empty. Workflows are shown only when the workflow file at the selected branch or tag declares `workflow_dispatch`. After an explicit submit, the dashboard links to the returned run and displays its queued status.
