/**
 * Local multiplayer demonstration server. It runs the real API against an in-memory embedded PostgreSQL (PGlite) and
 * stores fictional sessions whose tokens come from the environment, so several browsers can sign in without Discord.
 * ATLAS_DEMO_TOKEN_A and _B sign in two administrators of the Japan copy. ATLAS_DEMO_PLAYER_TOKENS ("account=token,...", accounts
 * from demoAccounts) also seeds the fictional Kestrel–Corvid multiplayer campaign with restricted player views.
 * It never reads Discord credentials and listens on loopback only. Do not deploy it.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseScenario } from '../../../packages/domain/model.js';
import { CampaignRepository } from '../src/repository.js';
import { migrate } from '../src/db.js';
import { serverTerrain } from '../src/terrain.js';
import { buildServer } from '../src/app.js';
import { administer, type PlayOperation } from '../src/play.js';
import { demoAccounts, multiplayerScenario, multiplayerSetup } from '../../../packages/shared-campaign/demo.js';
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
const tokenPattern = /^[a-zA-Z0-9_-]{43}$/;
const playerTokens = (process.env.ATLAS_DEMO_PLAYER_TOKENS ?? '').split(',').filter(Boolean).map((entry) => entry.split('='));
for (const [key, token] of playerTokens) {
  const account = demoAccounts[key as keyof typeof demoAccounts];
  if (!account || !token || !tokenPattern.test(token)) throw Error('ATLAS_DEMO_PLAYER_TOKENS holds account=token pairs with 43-character tokens.');
}
const tokenOf = new Map(playerTokens.map(([key, token]) => [key, token]));
if (tokenOf.size) for (const [key, account] of Object.entries(demoAccounts)) {
  await db.query('INSERT INTO pa_users (id, name) VALUES ($1, $2)', [account.id, account.name]);
  const token = tokenOf.get(key);
  if (token) await db.query("INSERT INTO pa_sessions (digest, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')",
    [createHash('sha256').update(token).digest('base64url'), account.id]);
}
const repository = new CampaignRepository(db);
const japan = parseScenario(JSON.parse(readFileSync(new URL('../../../scenarios/japan-oob/japan-1941-12-08.scenario.json', import.meta.url), 'utf8')));
const campaign = await repository.create(users[0], { ...japan, name: 'Japan 1941 shared demonstration copy' }, 'unrestricted-testing');
await administer(repository, users[0], campaign.id, [{ kind: 'member.save', member: { id: users[1].id, role: 'admin', factionIds: [] } }]);
let multiplayer: string | undefined;
if (tokenOf.size) {
  const scenario = multiplayerScenario();
  const created = await repository.create(demoAccounts.umpire, scenario, 'restricted');
  await administer(repository, demoAccounts.umpire, created.id, multiplayerSetup(scenario) as unknown as PlayOperation[]);
  multiplayer = created.id;
}
const app = buildServer({ db, environment: serverTerrain(new URL('../../web/public/', import.meta.url).pathname), pollIntervalMs: 500,
  auth: { clientId: 'demo', clientSecret: 'demo-only', frontendOrigin, redirectUri: 'http://127.0.0.1:' + port + '/api/v1/auth/discord/callback', secureCookies: false } });
await app.listen({ host: '127.0.0.1', port });
console.log(JSON.stringify({ campaignId: campaign.id, multiplayer, api: 'http://127.0.0.1:' + port + '/api/v1' }));
