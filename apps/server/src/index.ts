import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { buildServer } from './app.js';
import { migrate, openDatabase } from './db.js';
import { serverTerrain } from './terrain.js';

const databaseUrl = z.string().url().regex(/^postgres(?:ql)?:\/\//).parse(process.env.DATABASE_URL);
const poolMax = z.coerce.number().int().min(1).max(100).default(10).parse(process.env.ATLAS_DB_POOL_MAX || undefined);
const db = openDatabase(databaseUrl, poolMax);
if (process.argv.includes('--migrate')) {
  try { await migrate(db); } finally { await db.close(); }
} else {
  const config = z.object({
    ATLAS_FRONTEND_URL: z.string().url(),
    ATLAS_DISCORD_CLIENT_ID: z.string().min(1),
    ATLAS_DISCORD_CLIENT_SECRET: z.string().min(1),
    ATLAS_DISCORD_REDIRECT_URI: z.string().url(),
    ATLAS_ASSET_DIR: z.string().min(1).default(fileURLToPath(new URL('../../web/public/', import.meta.url))),
    ATLAS_HOST: z.string().default('127.0.0.1'),
    PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  }).parse(process.env);
  const redirect = new URL(config.ATLAS_DISCORD_REDIRECT_URI);
  if (redirect.pathname !== '/api/v1/auth/discord/callback' || redirect.search) {
    throw Error('The Discord redirect URI must end in /api/v1/auth/discord/callback.');
  }
  // Fail at startup if migrations have not been applied instead of accepting requests against a partial schema.
  await db.query('SELECT 1 FROM pa_campaigns LIMIT 1');
  const app = buildServer({ db, environment: serverTerrain(config.ATLAS_ASSET_DIR), logger: true,
    auth: { clientId: config.ATLAS_DISCORD_CLIENT_ID, clientSecret: config.ATLAS_DISCORD_CLIENT_SECRET,
      frontendOrigin: config.ATLAS_FRONTEND_URL, redirectUri: redirect.href, secureCookies: redirect.protocol === 'https:' } });
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => { void app.close().finally(() => db.close()); });
  }
  try { await app.listen({ host: config.ATLAS_HOST, port: config.PORT }); }
  catch (error) { await db.close(); throw error; }
}
