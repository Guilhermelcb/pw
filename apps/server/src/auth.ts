import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Database } from './db.js';

export type SessionUser = { id: string; name: string };

export interface AuthOptions {
  db: Database;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  frontendOrigin: string;
  secureCookies: boolean;
  fetch?: typeof fetch;
}

const stateLifetime = 10 * 60;
const sessionLifetime = 7 * 24 * 60 * 60;
const tokenPattern = /^[a-zA-Z0-9_-]{43}$/;
const discordIssuer = 'https://discord.com';
const tokenEndpoint = new URL('/api/v10/oauth2/token', discordIssuer);
const profileEndpoint = new URL('/api/v10/users/@me', discordIssuer);

const tokenResponse = z.object({
  access_token: z.string().min(1),
  token_type: z.string().regex(/^Bearer$/i),
});
const profileResponse = z.object({
  id: z.string().regex(/^\d{1,20}$/),
  username: z.string().trim().min(1).max(120),
  global_name: z.string().trim().min(1).max(120).nullish(),
});
const callbackQuery = z.object({
  code: z.string().min(1).max(1024).optional(),
  state: z.string().regex(tokenPattern),
  iss: z.literal(discordIssuer).optional(),
  error: z.string().optional(),
});

const randomToken = () => randomBytes(32).toString('base64url');
const digest = (token: string) => createHash('sha256').update(token).digest('base64url');
const expiry = (seconds: number) => new Date(Date.now() + seconds * 1_000).toISOString();

function cookieValue(request: FastifyRequest, name: string): string | undefined {
  const prefix = `${name}=`;
  const token = request.headers.cookie?.split(';').map((item) => item.trim())
    .find((item) => item.startsWith(prefix))?.slice(prefix.length);
  return token && tokenPattern.test(token) ? token : undefined;
}

function sessionCookie(name: string, value: string, maxAge: number, secure: boolean): string {
  return `${name}=${value}; Max-Age=${maxAge}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

function preventCaching(reply: FastifyReply) {
  reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
}

function validEndpoint(url: URL, secure: boolean): boolean {
  if (url.username || url.password || url.hash) return false;
  if (secure) return url.protocol === 'https:';
  return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

async function fetchIdentity(code: string, verifier: string, options: AuthOptions): Promise<SessionUser> {
  const request = options.fetch ?? fetch;
  const token = await request(tokenEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: options.clientId,
      client_secret: options.clientSecret,
      redirect_uri: options.redirectUri,
      code,
      code_verifier: verifier,
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!token.ok) throw Error('Discord denied the authorization exchange.');
  const { access_token: accessToken } = tokenResponse.parse(await token.json());
  const profile = await request(profileEndpoint, {
    headers: { authorization: `Bearer ${accessToken}` },
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!profile.ok) throw Error('Discord did not provide a user profile.');
  const result = profileResponse.parse(await profile.json());
  return { id: result.id, name: result.global_name ?? result.username };
}

/** Registers paths relative to the parent Fastify plugin prefix. */
export function registerAuth(app: FastifyInstance, options: AuthOptions) {
  const frontend = new URL(options.frontendOrigin);
  const callback = new URL(options.redirectUri);
  const { db, secureCookies } = options;
  if (!options.clientId || !options.clientSecret)
    throw Error('Configure a Discord application ID and secret.');
  if ((!secureCookies && process.env.NODE_ENV === 'production') ||
      !validEndpoint(frontend, secureCookies) || !validEndpoint(callback, secureCookies))
    throw Error('Configure HTTPS for Discord and the frontend. Local HTTP is supported on loopback only.');

  const prefix = secureCookies ? '__Host-' : '';
  const sessionName = `${prefix}pa_session`;
  const browserName = `${prefix}pa_oauth`;
  const cookie = (name: string, value: string, age: number) => sessionCookie(name, value, age, secureCookies);

  async function readSession(request: FastifyRequest): Promise<SessionUser | undefined> {
    const session = cookieValue(request, sessionName);
    if (!session) return undefined;
    const [user] = await db.query<SessionUser>(`SELECT u.id, u.name FROM pa_users u
      JOIN pa_sessions s ON s.user_id = u.id WHERE s.digest = $1 AND s.expires_at > now()`, [digest(session)]);
    return user;
  }

  app.get('/auth/discord', async (_request, reply) => {
    preventCaching(reply);
    const state = randomToken();
    const browser = randomToken();
    const verifier = randomToken();
    await db.query('DELETE FROM pa_oauth_attempts WHERE expires_at <= now()');
    await db.query(`INSERT INTO pa_oauth_attempts (state_digest, browser_digest, verifier, expires_at)
      VALUES ($1, $2, $3, $4)`, [digest(state), digest(browser), verifier, expiry(stateLifetime)]);
    const url = new URL('/oauth2/authorize', discordIssuer);
    url.search = new URLSearchParams({
      response_type: 'code',
      client_id: options.clientId,
      redirect_uri: options.redirectUri,
      scope: 'identify',
      state,
      code_challenge: digest(verifier),
      code_challenge_method: 'S256',
    }).toString();
    reply.header('set-cookie', cookie(browserName, browser, stateLifetime));
    return reply.redirect(url.href);
  });

  app.get('/auth/discord/callback', async (request, reply) => {
    preventCaching(reply);
    const parameters = callbackQuery.safeParse(request.query);
    const browser = cookieValue(request, browserName);
    if (!parameters.success || !browser)
      return reply.code(400).send({ message: 'Start a new Discord sign-in from Pacific Atlas.' });
    const { code, state, error } = parameters.data;
    const [attempt] = await db.query<{ verifier: string }>(`DELETE FROM pa_oauth_attempts
      WHERE state_digest = $1 AND browser_digest = $2 AND expires_at > now() RETURNING verifier`,
    [digest(state), digest(browser)]);
    if (!attempt) return reply.code(400).send({ message: 'This Discord sign-in expired or was already used.' });
    reply.header('set-cookie', cookie(browserName, '', 0));
    if (error || !code) return reply.code(400).send({ message: 'Discord sign-in was cancelled. You can start again from Pacific Atlas.' });

    let user: SessionUser;
    try {
      user = await fetchIdentity(code, attempt.verifier, options);
    } catch {
      return reply.code(502).send({ message: 'Discord sign-in could not be verified. Start again from Pacific Atlas.' });
    }
    const previous = cookieValue(request, sessionName);
    const session = randomToken();
    await db.transaction(async (sql) => {
      await sql.query(`INSERT INTO pa_users (id, name) VALUES ($1, $2)
        ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, updated_at = now()`, [user.id, user.name]);
      await sql.query('DELETE FROM pa_sessions WHERE expires_at <= now() OR digest = $1', [previous ? digest(previous) : null]);
      await sql.query('INSERT INTO pa_sessions (digest, user_id, expires_at) VALUES ($1, $2, $3)',
        [digest(session), user.id, expiry(sessionLifetime)]);
    });
    reply.header('set-cookie', cookie(sessionName, session, sessionLifetime));
    return reply.redirect(frontend.href);
  });

  app.get('/auth/session', async (request, reply) => {
    preventCaching(reply);
    const user = await readSession(request);
    if (!user) return reply.code(401).send({ message: 'Sign in with Discord to access shared campaigns.' });
    return reply.send(user);
  });

  app.post('/auth/logout', async (request, reply) => {
    preventCaching(reply);
    if (request.headers.origin !== frontend.origin)
      return reply.code(403).send({ message: 'Sign out from the configured Pacific Atlas site.' });
    const session = cookieValue(request, sessionName);
    if (session) await db.query('DELETE FROM pa_sessions WHERE digest = $1', [digest(session)]);
    return reply.header('set-cookie', cookie(sessionName, '', 0)).code(204).send();
  });

  return { readSession };
}
