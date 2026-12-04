import { createHash } from 'node:crypto';
import fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerAuth } from '../src/auth.js';
import { migrate, type Database } from '../src/db.js';
import { testDatabase } from './database.js';

const frontendOrigin = 'https://atlas.example.test';
const oauthPath = '/api/v1/auth';
const account = { id: '10000000000000042', name: 'Campaign owner' };
const request = vi.fn<typeof fetch>();
let db: Database;
let app: FastifyInstance;

function cookieHeaders(response: { headers: { 'set-cookie'?: string | string[] } }): string[] {
  const cookies = response.headers['set-cookie'];
  return typeof cookies === 'string' ? [cookies] : (cookies ?? []);
}

function cookieOf(response: Parameters<typeof cookieHeaders>[0], name: string): string {
  return cookieHeaders(response).find((value) => value.startsWith(name + '='))?.split(';')[0] ?? '';
}

async function start() {
  const redirect = await app.inject(oauthPath + '/discord');
  expect(redirect.statusCode).toBe(302);
  const authorize = new URL(redirect.headers.location!);
  return { authorize, browser: cookieOf(redirect, '__Host-pa_oauth'), redirect };
}

beforeEach(async () => {
  db = testDatabase();
  await migrate(db);
  app = fastify();
  request.mockReset();
  request.mockImplementation(async (input) => {
    if ((input as URL).pathname.endsWith('/token'))
      return Response.json({ access_token: 'test-discord-token', token_type: 'Bearer' });
    return Response.json({ id: account.id, global_name: account.name, username: 'owner-account' });
  });
  await app.register(async (api) => {
    registerAuth(api, {
      db, clientId: '10000000000000000', clientSecret: 'test-discord-client', frontendOrigin,
      redirectUri: 'https://api.example.test' + oauthPath + '/discord/callback', secureCookies: true, fetch: request,
    });
  }, { prefix: '/api/v1' });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  await db.close();
});

describe('Discord authentication', () => {
  it('binds one-time Discord state to its initiating browser and establishes a revocable session', async () => {
    const { authorize, browser, redirect } = await start();
    const state = authorize.searchParams.get('state')!;
    expect(authorize.origin).toBe('https://discord.com');
    expect(authorize.searchParams.get('scope')).toBe('identify');
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
    expect(cookieHeaders(redirect)[0]).toMatch(/Path=\/; HttpOnly; SameSite=Lax; Secure/);
    const callbackUrl = oauthPath + '/discord/callback?code=discord-code&state=' + state;
    expect((await app.inject(callbackUrl)).statusCode).toBe(400);
    const other = await start();
    expect((await app.inject({ url: callbackUrl, headers: { cookie: other.browser } })).statusCode).toBe(400);
    expect(request).not.toHaveBeenCalled();

    const completion = await app.inject({ url: callbackUrl, headers: { cookie: browser } });
    expect(completion.statusCode).toBe(302);
    expect(completion.headers['cache-control']).toBe('no-store');
    expect(completion.headers.location).toBe(frontendOrigin + '/');
    const verifier = (request.mock.calls[0][1]?.body as URLSearchParams).get('code_verifier')!;
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(authorize.searchParams.get('code_challenge'));
    expect((request.mock.calls[1][1]?.headers as Record<string, string>).authorization).toBe('Bearer test-discord-token');

    const cookie = cookieOf(completion, '__Host-pa_session');
    const session = await app.inject({ url: oauthPath + '/session', headers: { cookie } });
    expect(session.json()).toEqual(account);
    expect((await app.inject({ url: callbackUrl, headers: { cookie: browser } })).statusCode).toBe(400);
    expect(request).toHaveBeenCalledTimes(2);

    const logout = { method: 'POST' as const, url: oauthPath + '/logout', headers: { cookie } };
    expect((await app.inject(logout)).statusCode).toBe(403);
    expect((await app.inject({ ...logout, headers: { cookie, origin: frontendOrigin } })).statusCode).toBe(204);
    expect((await app.inject({ url: oauthPath + '/session', headers: { cookie } })).statusCode).toBe(401);
  });

  it('rejects expired state and fails closed if Discord does not authenticate the user', async () => {
    const { authorize, browser } = await start();
    await db.query("UPDATE pa_oauth_attempts SET expires_at = now() - interval '1 second'");
    const callback = '/discord/callback?code=discord-code&state=';
    expect((await app.inject({ url: oauthPath + callback + authorize.searchParams.get('state'), headers: { cookie: browser } })).statusCode).toBe(400);
    expect(request).not.toHaveBeenCalled();

    const next = await start();
    request.mockResolvedValueOnce(new Response(null, { status: 400 }));
    const failure = await app.inject({
      url: oauthPath + callback + next.authorize.searchParams.get('state'),
      headers: { cookie: next.browser },
    });
    expect(failure.statusCode).toBe(502);
    expect(cookieOf(failure, '__Host-pa_session')).toBe('');
    expect(await db.query('SELECT id FROM pa_users')).toEqual([]);
  });
});
