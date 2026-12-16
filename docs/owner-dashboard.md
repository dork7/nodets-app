# Owner ticket dashboard setup

The dashboard is at `/owner`. It is disabled until every variable below is configured. Only GitHub user ID `54894721` can complete sign-in. The GitHub App must be installed on the dork7 account and on the private repositories the owner wants to see. No GitHub token is stored in the repository or sent to page JavaScript. The server keeps the user access token in an authenticated, encrypted, HttpOnly, Secure cookie for one hour. The cookie is `SameSite=Lax`, because browsers do not send a `Strict` cookie when GitHub returns the owner to the site. Mutations also require an exact Origin and CSRF token.

Signing out ends the session on the server, revokes its GitHub token and shows `/owner/signed-out`. The owner's authorization of the GitHub App stays in place, so signing in again may not ask for consent.

## GitHub App

Signed in to GitHub as dork7, open **Settings > Developer settings > GitHub Apps > New GitHub App**:

1. Homepage URL: `https://nodets-app.onrender.com`.
2. Callback URL: **`https://nodets-app.onrender.com/owner/callback`**.
3. Leave **Request user authorization (OAuth) during installation** off. That flow starts at GitHub, so it arrives without the dashboard's sign-in state and is refused with 403. Sign-in always starts at `/owner`.
4. Turn the webhook off. The app does not use one.
5. Repository permissions: **Metadata: read**, **Issues: read and write**, **Pull requests: read**, **Actions: read and write**, and **Contents: read** (to inspect workflow declarations). **Projects: read** is optional and adds project status, which is best effort because GitHub App access to personal Projects can differ.
6. Allow installation only on this account, then create the app.
7. Copy the **Client ID** and generate a **Client secret**. No app private key or installation token is needed.
8. Choose **Install App**, install it on dork7, and select the repositories to show. Choose all repositories if newly created ones should appear automatically.

## Render web service

Use the existing Render **Web Service** for `dork7/nodets-app`, with its production branch set to `master`. This repo has no `render.yaml`; the service settings live in Render. For a native Node service, set the root directory to the repository root, build command to `npm ci --include=dev && npm run build`, start command to `npm start`, and health check path to `/v1/health-check`. The `--include=dev` flag keeps `tsup` available when `NODE_ENV=production` is set. The repo's `.nvmrc` selects Node LTS for this runtime. If the existing service uses Docker instead, keep that runtime: the root `Dockerfile` already runs `npm ci`, `npm run build`, and `npm run start`, with its own `node:current-slim` base image. Do not change runtime types just for this dashboard. The app starts its HTTP and WebSocket server together from `src/index.ts` and listens on Render's `PORT`.

Before merging the PR, open the service's **Environment** page, keep every existing variable, and add these four. Choose **Save only** if it is offered, so nothing deploys yet:

- `GITHUB_APP_CLIENT_ID`: GitHub App client ID.
- `GITHUB_APP_CLIENT_SECRET`: GitHub App client secret.
- `OWNER_SESSION_SECRET`: at least 32 cryptographically random characters; for example, `openssl rand -hex 32`. Keep this stable across deployments; rotating it logs out existing sessions.
- `OWNER_DASHBOARD_ORIGIN`: **`https://nodets-app.onrender.com`**, with no trailing slash or path. It must match the GitHub App callback host.

Keep the service's existing application variables. For a new service, the required values in `src/common/utils/envConfig.ts` also include `NODE_ENV=production`, `ENV=production`, `HOST=0.0.0.0`, `BASE_URL` and `CORS_ORIGIN` set to the production origin, `COMMON_RATE_LIMIT_MAX_REQUESTS`, `COMMON_RATE_LIMIT_WINDOW_MS`, `API_VERSION=v1`, `CLIENT_ID`, `PRODUCTS_API`, `MONGO_URI`, `MONGO_URI_LOCAL`, `MONGO_URI_TESTS`, `MONGO_URI_TESTS_LOCAL`, `REDIS_HOST`, `REDIS_PORT`, `KAFKA_BROKER`, `SLACK_TOKEN`, `SLACK_CHANNEL`, and `OPENAI_API_KEY`; use the existing service's working values and `.env.template` as the guide. Render supplies `PORT` to web services.

A new service also needs these settings. The app does not start without the first three:

| Variable                               | Value                                                                                      |
| -------------------------------------- | ------------------------------------------------------------------------------------------ |
| `COMMON_RATE_LIMIT_MAX_REQUESTS`       | Requests allowed per visitor in each window, for example `2000`                            |
| `COMMON_RATE_LIMIT_WINDOW_MS`          | Despite its name, the window is 900 times this many milliseconds. `1000` gives 15 minutes  |
| `MINIO_ENDPOINT`                       | MinIO host name without `http://`. Set it to `localhost` if the service does not use MinIO |
| `MINIO_PORT`                           | MinIO port, usually `9000`                                                                 |
| `MINIO_ACCESS_KEY`, `MINIO_SECRET_KEY` | MinIO credentials. Only needed when the service uses MinIO                                 |
| `MINIO_USE_SSL`, `MINIO_BUCKET`        | Optional. Default to plain HTTP and the `uploads` bucket                                   |

The owner dashboard's four variables are optional to boot the existing app, but login fails closed until all four are valid.

## Deploy and check

1. Merge the PR to `master`. If Render does not deploy by itself, use **Manual Deploy > Deploy latest commit**.
2. Check that `/v1/health-check` returns 200.
3. Open `/owner` in a private window and sign in as dork7. The dashboard must load after one trip through GitHub. A different GitHub account must see `Owner access only`.
4. Search the Render logs for `__Host-owner_session=` and `code=`. Neither may show a value. If one does, rotate `OWNER_SESSION_SECRET` and redeploy.
5. Test one harmless issue edit, then one harmless workflow. A dispatch starts a real run.

On 11 December 2026, the live health check returned HTTP 200 and `/owner` returned the Swagger UI fallback, so the dashboard was not deployed then. The repository's GitHub homepage still points to the old Vercel site; use the Render URL above for OAuth.

## Tests

`npm test` covers the routes. `npm run test:browser` builds the app and signs in with a real Chromium through a mock GitHub, using fake tokens only. It needs `openssl` and a browser: run `npx playwright-core install chromium` once, or set `CHROME_PATH`.

## Limits

The issue list shows up to 100 issues and 100 pull requests per repository. Project status is read through GraphQL when the app has Projects permission; if it cannot be read, the ticket says so. Workflows are shown only when the workflow file at the selected branch or tag declares `workflow_dispatch`. A workflow whose file is missing there, or cannot be read, is skipped and named. Optional inputs left as **Not set** are not sent. After an explicit submit, the dashboard links to the returned run and displays its queued status.
