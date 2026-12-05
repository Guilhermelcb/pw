# Deployment

The frontend remains a static build (Vercel or any static host, plus the standalone HTML). The shared-campaign backend in `apps/server` is a conventional Node.js service with a PostgreSQL database. Both are optional for local mode.

## Configuration

Copy `apps/server/.env.example` to `apps/server/.env`. Never commit the filled-in file or OAuth secrets.

| Variable | Required | Meaning |
| --- | --- | --- |
| `DATABASE_URL` | yes | `postgres://` connection string. Append `?sslmode=require` when the database is reached over the public internet. |
| `ATLAS_FRONTEND_URL` | yes | Origin of the web frontend. Used for CORS, the write `Origin` check and the post-sign-in redirect. |
| `ATLAS_DISCORD_CLIENT_ID` | yes | Discord application ID. |
| `ATLAS_DISCORD_CLIENT_SECRET` | yes | Discord application secret. |
| `ATLAS_DISCORD_REDIRECT_URI` | yes | Public URL ending in `/api/v1/auth/discord/callback`. Register it in the Discord application. HTTPS turns on secure cookies. |
| `ATLAS_ASSET_DIR` | no | Directory with `geography/` and `terrain/`. Defaults to `apps/web/public`. Use the same dataset revisions the frontend serves. |
| `ATLAS_HOST`, `PORT` | no | Listen address (default `127.0.0.1`) and port (default `8787`). Containers set `ATLAS_HOST=0.0.0.0`; platforms such as Render and Railway set `PORT`. |
| `ATLAS_DB_POOL_MAX` | no | Database connections per process (default 10). |
| `NODE_OPTIONS` | no | Use `--max-old-space-size=192` on instances with 512 MB of memory. |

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

## Recommended topology: Vercel frontend, API behind the same origin

Browsers increasingly block cross-site cookies, so the frontend and the API must share one site. The supported configuration keeps one origin:

```
browser ──▶ https://<frontend>.vercel.app            static frontend
        ──▶ https://<frontend>.vercel.app/api/v1/*   Vercel rewrite ──▶ https://<backend>/api/v1/*
```

- The session cookie is set by `https://<frontend>` and is first-party. `SameSite=Lax` and `Secure` apply.
- `ATLAS_FRONTEND_URL` is `https://<frontend>`, and the Discord redirect is `https://<frontend>/api/v1/auth/discord/callback`. Discord returns to the frontend origin, and Vercel forwards the callback to the backend.
- Writes carry `Origin: https://<frontend>`, which the server checks.
- No `atlas-shared-api` meta element is needed.

Add the rewrite with the backend's public origin and commit `vercel.json`:

```bash
node tools/deploy/vercel-api-rewrite.mjs https://pacific-atlas-api.onrender.com
```

A custom domain works the same way: put the frontend on `atlas.example.org` and either keep the rewrite or serve the API at `api.atlas.example.org` (same site) with the meta element pointing at it.

**Streaming through the rewrite.** The server writes `retry:` as soon as a stream opens, sends a heartbeat every 15 seconds, and sets `Cache-Control: no-store, no-transform` and `X-Accel-Buffering: no`. Vercel's proxy waits up to 120 seconds for the backend's first byte, which covers a free Render cold start (about a minute). Vercel does not document SSE behaviour for external rewrites, and this has **not** been verified on a live deployment. If streams are buffered or cut, the client still recovers: it reconnects with `Last-Event-ID` and replays missed revisions. As a fallback, serve the API on a subdomain of the frontend's own domain and point the `atlas-shared-api` meta element at it.

## Render (free tier)

`render.yaml` is a Blueprint for one free web service (Docker, `apps/server/Dockerfile`) and one free PostgreSQL 17 database. It sets `NODE_ENV=production`, `ATLAS_HOST=0.0.0.0`, `/health` as the health check, `DATABASE_URL` from the database, and a heap cap. Render provides `PORT`. The container applies migrations before it starts the server. The application has no Render-specific code; the same image runs on Railway, Fly.io or any container host.

Remaining steps. These need the project owner's Render, Vercel and Discord accounts, and **none has been done**:

1. In Discord's developer portal, create an application, add the redirect `https://<frontend>/api/v1/auth/discord/callback`, and copy the client ID and secret.
2. In Render, create a Blueprint from the repository. Confirm that both resources use the **Free** plan, then enter `ATLAS_FRONTEND_URL`, `ATLAS_DISCORD_REDIRECT_URI`, `ATLAS_DISCORD_CLIENT_ID` and `ATLAS_DISCORD_CLIENT_SECRET` when prompted. `autoDeploy` is off; deploy manually.
3. When `GET https://<backend>/health` returns `{"status":"ok"}`, run `node tools/deploy/vercel-api-rewrite.mjs https://<backend>`, commit `vercel.json` and redeploy the frontend.
4. Open `https://<frontend>/?mode=shared`, sign in with Discord in two browsers, import the playable scenario and follow the multiplayer acceptance checklist below.

**Free-tier limits and what they mean here.**

- The web service has 512 MB of memory and a fraction of a CPU, and spins down after 15 minutes without requests. The first request after that takes about a minute. An open SSE stream is inbound traffic, but whether it keeps the instance awake has not been verified.
- With the playable 5 MB campaign, the server process peaked at about 607 MiB without a heap cap and 380–420 MiB with `--max-old-space-size=160` to `192` (local measurement on macOS; Linux usually reports less). The Blueprint sets 192.
- The filesystem is ephemeral. The server keeps no authoritative data on disk: campaigns, sessions and history live in PostgreSQL. Only the static geographical assets in the image are read from disk. Advancement previews live in memory for five minutes and are lost on restart; the administrator previews again.
- **Free databases expire 30 days after creation** and have no backups. Export campaigns and run `pg_dump` before the expiry date, then restore into a new database (or a paid one) as below.

## Database

- `pnpm --dir apps/server migrate` applies the SQL files in `apps/server/migrations` in order, under an advisory lock, and records them in `pa_schema_migrations`. It is safe to run on every deployment, and the container runs it on every start.
- Add a migration as a new numbered file and append it to the list in `src/db.ts`. Never edit an applied migration. v0.8.1 adds `0002_change_reversal.sql` (reversal data on the change log).
- The server refuses to start if the schema has not been migrated. `GET /health` returns `200 {"status":"ok"}` when the database is reachable and migrated, and `503` otherwise.

### Backup and restore

Back up the whole database in PostgreSQL's custom format. Use a `pg_dump` whose major version is at least the server's (17 for the Blueprint). For a Render database, use its **External Database URL** from the dashboard and add your IP address to the database's access control temporarily.

```bash
pg_dump --format=custom --no-owner --no-acl --file pacific-atlas-$(date +%Y%m%d).dump "$DATABASE_URL"
```

Restore into an empty database (a new free database, a paid one, or a local one):

```bash
pg_restore --no-owner --no-acl --exit-on-error --dbname "$NEW_DATABASE_URL" pacific-atlas-20261205.dump
```

Then point `DATABASE_URL` at the new database and redeploy; the server applies any newer migrations on start. Inspect a backup without restoring it:

```bash
pg_restore --list pacific-atlas-20261205.dump
```

Each campaign can also be exported as a portable scenario file (**Export portable scenario** in the shared workspace, or the request below), which local mode opens and shared mode re-imports. An export keeps the campaign state but not the server's revision history or memberships.

```bash
curl --fail --cookie "__Host-pa_session=<value from your browser>" https://<frontend>/api/v1/campaigns/<id>/export -o campaign.scenario.json
```

`apps/server/tools/validate-production.mjs` runs this round trip (dump, restore into a new database, start the server on it and compare the export) against a real PostgreSQL server.

## Multiplayer acceptance on a hosted deployment

Not performed: no hosting or Discord credentials were available. With them, check in two browsers signed in as different Discord accounts:

1. Sign-in, campaign creation from the playable scenario, granting the second account administrator access.
2. A record edit in one browser appears in the other within a few seconds; a stale edit from the other is rejected.
3. Bulk edit and reversal from **Administration**; the second browser follows both.
4. Plan and schedule an air mission, advance the regional clocks, and check that fuel at the host decreases and the mission completes in both browsers.
5. Put one browser offline, advance, reconnect, and check that it catches up.
6. Restart the service from the Render dashboard and check that both browsers reconnect with no lost revisions.
7. Read memory, CPU and response times from the Render metrics page, and the cold-start time after 15 idle minutes.

## Other hosts

- **Railway, Fly.io, a VPS.** Build `apps/server/Dockerfile` from the repository root, provide `DATABASE_URL` and the variables above, and route `/api/v1` from the frontend origin to it. The image runs migrations on start.
- **Without Docker.** `pnpm install`, `pnpm --dir apps/server build`, `pnpm --dir apps/server migrate`, then `node apps/server/dist/index.js` with the environment set.
- **Streams.** Server-Sent Events need a proxy that does not buffer `text/event-stream`. One process accepts up to 96 concurrent streams.

No hosted service has been provisioned. Choosing a paid plan is a project-owner decision.
