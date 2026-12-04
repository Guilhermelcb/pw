/**
 * Local multiplayer demonstration server. It runs the real API against an in-memory embedded PostgreSQL (PGlite) and
 * stores two fictional sessions whose tokens come from the environment, so two browsers can sign in without Discord.
 * It never reads Discord credentials and listens on loopback only. Do not deploy it.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseScenario } from '../../../packages/domain/model.js';
import { CampaignRepository } from '../src/repository.js';
import { migrate } from '../src/db.js';
import { serverTerrain } from '../src/terrain.js';
import { buildServer } from '../src/app.js';
import { testDatabase } from '../tests/database.js';

const port = Number(process.env.ATLAS_DEMO_PORT ?? 8797);
const frontendOrigin = process.env.ATLAS_DEMO_FRONTEND ?? 'http://127.0.0.1:5331';
const tokens = [process.env.ATLAS_DEMO_TOKEN_A, process.env.ATLAS_DEMO_TOKEN_B];
if (tokens.some((token) => !token || !/^[a-zA-Z0-9_-]{43}$/.test(token))) throw Error('Set ATLAS_DEMO_TOKEN_A and ATLAS_DEMO_TOKEN_B to 43-character base64url tokens.');
const users = [{ id: '40000000000000001', name: 'Fictional administrator A' }, { id: '40000000000000002', name: 'Fictional administrator B' }];

const db = testDatabase();
await migrate(db);
for (const [i, user] of users.entries()) {
  await db.query('INSERT INTO pa_users (id, name) VALUES ($1, $2)', [user.id, user.name]);
  await db.query("INSERT INTO pa_sessions (digest, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')",
    [createHash('sha256').update(tokens[i]!).digest('base64url'), user.id]);
}
const repository = new CampaignRepository(db);
const japan = parseScenario(JSON.parse(readFileSync(new URL('../../../scenarios/japan-oob/japan-1941-12-08.scenario.json', import.meta.url), 'utf8')));
const campaign = await repository.create(users[0].id, { ...japan, name: 'Japan 1941 shared demonstration copy' }, 'unrestricted-testing');
await repository.grant(users[0].id, campaign.id, users[1].id, 'admin');
const app = buildServer({ db, environment: serverTerrain(new URL('../../web/public/', import.meta.url).pathname), pollIntervalMs: 500,
  auth: { clientId: 'demo', clientSecret: 'demo-only', frontendOrigin, redirectUri: 'http://127.0.0.1:' + port + '/api/v1/auth/discord/callback', secureCookies: false } });
await app.listen({ host: '127.0.0.1', port });
console.log(JSON.stringify({ campaignId: campaign.id, api: 'http://127.0.0.1:' + port + '/api/v1' }));
