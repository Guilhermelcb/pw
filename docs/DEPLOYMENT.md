# Deployment

The frontend remains a static build (Vercel or any static host, plus the standalone HTML). The shared-campaign backend in `apps/server` is a conventional Node.js service with a PostgreSQL database. Both are optional for local mode.

## Configuration

Copy `apps/server/.env.example` to `apps/server/.env`. Never commit the filled-in file or OAuth secrets.

| Variable | Required | Meaning |
| --- | --- | --- |
| `DATABASE_URL` | yes | `postgres://` connection string. |
| `ATLAS_FRONTEND_URL` | yes | Origin of the web frontend. Used for CORS, the write `Origin` check and the post-sign-in redirect. |
| `ATLAS_DISCORD_CLIENT_ID` | yes | Discord application ID. |
| `ATLAS_DISCORD_CLIENT_SECRET` | yes | Discord application secret. |
| `ATLAS_DISCORD_REDIRECT_URI` | yes | Public URL ending in `/api/v1/auth/discord/callback`. Register it in the Discord application. HTTPS turns on secure cookies. |
| `ATLAS_ASSET_DIR` | no | Directory with `geography/` and `terrain/`. Defaults to `apps/web/public`. Use the same dataset revisions the frontend serves. |
| `ATLAS_HOST`, `PORT` | no | Listen address (default `127.0.0.1`) and port (default `8787`). |

Plain HTTP is accepted only on loopback addresses. In production, `NODE_ENV=production` requires HTTPS for the frontend and the redirect URI.

## Local development

```bash
docker compose up -d database
```

```bash
pnpm --dir apps/server build
```

```bash
pnpm --dir apps/server migrate
```

```bash
pnpm --dir apps/server dev
```

```bash
pnpm dev
```

Open `http://127.0.0.1:5173/?mode=shared`. Without a `<meta name="atlas-shared-api">` element the frontend calls `/api/v1` on its own origin. During development, either add that element with `http://127.0.0.1:8787` to `apps/web/index.html` locally, or put both behind one origin.

`docker compose up` builds and runs both the database and the server. The server container applies pending migrations before it starts.

To try two browsers without a Discord application, run the demonstration server. It uses an in-memory database, two fictional sessions and a copy of the Japan scenario. It listens on loopback only and must not be deployed.

```bash
PW_DISABLE_TS_ESM=1 pnpm exec playwright test -c playwright.shared.config.ts
```

## Database

- `pnpm --dir apps/server migrate` applies the SQL files in `apps/server/migrations` in order, under an advisory lock, and records them in `pa_schema_migrations`. It is safe to run on every deployment.
- Add a migration as a new numbered file and append it to the list in `src/db.ts`. Never edit an applied migration.
- The server refuses to start if the schema has not been migrated.
- Back up with `pg_dump`. Campaigns can also be exported as portable scenario files at `/api/v1/campaigns/:id/export`.

## Hosting

- **Backend.** Any Node.js 22+ host with a PostgreSQL 14+ database. Build with `docker build -f apps/server/Dockerfile .` or run `pnpm --dir apps/server build` and `node dist/index.js`. Terminate TLS at the platform's proxy. `GET /health` returns `200 {"status":"ok"}` when the database is reachable and migrated, and `503` otherwise.
- **Frontend on Vercel.** The existing `vercel.json` keeps working. Same-site cookies need the API on the same site as the frontend. Either add a Vercel rewrite from `/api/v1/:path*` to the backend, which keeps one origin, or serve the API from a subdomain of the frontend's domain and set the `atlas-shared-api` meta element to it. Set `ATLAS_FRONTEND_URL` to the exact frontend origin.
- **Streams.** Server-Sent Events need a proxy that does not buffer `text/event-stream`. The server sends `X-Accel-Buffering: no` and a heartbeat every 15 seconds. One process accepts up to 96 concurrent streams.

No hosted service has been provisioned. Choosing a paid plan is a project-owner decision.
