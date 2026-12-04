import { createHash, randomBytes } from 'node:crypto';
import { buildServer } from '../src/app.js';
import type { Database } from '../src/db.js';

export const frontendOrigin = 'http://127.0.0.1:5173';

/** Store a session directly, as the Discord callback would, and return its cookie. */
export async function signIn(database: Database, user: { id: string; name: string }) {
  const token = randomBytes(32).toString('base64url');
  await database.query('INSERT INTO pa_users (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [user.id, user.name]);
  await database.query("INSERT INTO pa_sessions (digest, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')",
    [createHash('sha256').update(token).digest('base64url'), user.id]);
  return 'pa_session=' + token;
}

export function serverFor(database: Database, pollIntervalMs = 50) {
  return buildServer({ db: database, environment: async (s) => ({ at: s.campaignDate, sources: [] }), pollIntervalMs,
    auth: { clientId: '1', clientSecret: 'test-only', frontendOrigin, redirectUri: 'http://127.0.0.1:8787/api/v1/auth/discord/callback', secureCookies: false } });
}

