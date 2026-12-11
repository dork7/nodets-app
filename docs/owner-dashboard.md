# Owner ticket dashboard setup

The dashboard is at `/owner`. It is disabled until every variable below is configured. Only GitHub user ID `54894721` can complete sign-in. The GitHub App must be installed on the dork7 account and on the private repositories the owner wants to see. No GitHub token is stored in the repository or sent to page JavaScript. The server keeps the user access token in an authenticated, encrypted, HttpOnly, Secure, SameSite cookie for one hour. Mutations also require an exact Origin and CSRF token.

## GitHub App

Create a GitHub App owned by dork7. Set the homepage to the production Render service URL and enable **Request user authorization (OAuth) during installation**. Set its callback URL to `https://<actual-render-host>/owner/callback`, replacing the placeholder with the exact host shown on the existing Render service's Settings page (or its configured custom domain). Use the web application flow. Set repository permissions to **Metadata: read**, **Issues: read and write**, **Pull requests: read**, **Actions: read and write**, and **Contents: read** (to inspect workflow declarations). Set account Projects permission to **read** if project status should appear. Install the app on the dork7 account with access to the desired repositories; choose all repositories if newly created private repositories should appear automatically. Copy the app's **Client ID** and generate a **Client secret**. No app private key or installation token is needed.

## Render web service

Use the existing Render **Web Service** for `dork7/nodets-app`, with its production branch set to `master`. This repo has no `render.yaml`; the service settings live in Render. For a native Node service, set the root directory to the repository root, build command to `npm ci --include=dev && npm run build`, start command to `npm start`, and health check path to `/v1/health-check`. The `--include=dev` flag keeps `tsup` available when `NODE_ENV=production` is set. The repo's `.nvmrc` selects Node LTS for this runtime. If the existing service uses Docker instead, keep that runtime: the root `Dockerfile` already runs `npm ci`, `npm run build`, and `npm run start`, with its own `node:current-slim` base image. Do not change runtime types just for this dashboard. The app starts its HTTP and WebSocket server together from `src/index.ts` and listens on Render's `PORT`.

On the service's **Environment** page, add these four variables as secrets and choose **Save, rebuild, and deploy** after the PR is merged:

- `GITHUB_APP_CLIENT_ID`: GitHub App client ID.
- `GITHUB_APP_CLIENT_SECRET`: GitHub App client secret.
- `OWNER_SESSION_SECRET`: at least 32 cryptographically random characters; for example, `openssl rand -hex 32`. Keep this stable across deployments; rotating it logs out existing sessions.
- `OWNER_DASHBOARD_ORIGIN`: exact production HTTPS origin, such as `https://<actual-render-host>`, with no trailing slash or path. It must match the GitHub App callback host.

Keep the service's existing application variables. For a new service, the required values in `src/common/utils/envConfig.ts` also include `NODE_ENV=production`, `ENV=production`, `HOST=0.0.0.0`, `BASE_URL` and `CORS_ORIGIN` set to the production origin, `API_VERSION=v1`, `CLIENT_ID`, `PRODUCTS_API`, `MONGO_URI`, `MONGO_URI_LOCAL`, `MONGO_URI_TESTS`, `MONGO_URI_TESTS_LOCAL`, `REDIS_HOST`, `REDIS_PORT`, `KAFKA_BROKER`, `SLACK_TOKEN`, `SLACK_CHANNEL`, and `OPENAI_API_KEY`; use the existing service's working values and `.env.template` as the guide. Render supplies `PORT` to web services. The owner dashboard's four variables are optional to boot the existing app, but login fails closed until all four are valid.

After deployment, verify `GET /v1/health-check` returns success and `GET /owner` redirects to GitHub. Sign in as user ID 54894721 and check private repository access only after the app is installed. Run dispatches only when intentionally testing a real workflow. No real issue changes or workflow dispatches were made during automated tests. The public Render hostname was not recorded in this repo or its GitHub deployments, so confirm the exact URL in Render before configuring OAuth; do not substitute the old Vercel URL shown in the repository's GitHub homepage.

The issue list shows up to 100 issues and 100 pull requests per repository. Project status is read through GraphQL when the app has Projects permission; a missing permission leaves the status empty. Workflows are shown only when the workflow file at the selected branch or tag declares `workflow_dispatch`. After an explicit submit, the dashboard links to the returned run and displays its queued status.
