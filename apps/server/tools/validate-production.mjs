#!/usr/bin/env node
/**
 * Production validation against a real PostgreSQL server, using the production entry point (dist/index.js) exactly as a
 * container host runs it: migrations, health check, scenario import, concurrent edits, transactional advancement, event
 * streams, a crash and restart, and a pg_dump / pg_restore round trip.
 *
 *   pnpm --dir apps/server build
 *   ATLAS_VALIDATION_DATABASE_URL=postgres://user@127.0.0.1:5432/postgres node apps/server/tools/validate-production.mjs
 *
 * The URL names a maintenance database; the script creates and drops its own databases next to it. pg_dump and
 * pg_restore must be on PATH and match the server's major version. Sessions are inserted directly (no Discord).
 */
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

const admin = process.env.ATLAS_VALIDATION_DATABASE_URL;
if (!admin) throw Error('Set ATLAS_VALIDATION_DATABASE_URL to a PostgreSQL maintenance database URL.');
const root = new URL('../../../', import.meta.url);
const server = new URL('../dist/index.js', import.meta.url).pathname;
const scenarioPath = process.argv[2] ?? 'scenarios/japan-oob/japan-1941-12-08.playable.scenario.json';
const scenario = JSON.parse(readFileSync(new URL(scenarioPath, root), 'utf8'));
const frontend = 'http://127.0.0.1:5173';
const port = 18000 + Math.floor(Math.random() * 1000);
const results = {};
const check = (condition, message) => { if (!condition) throw Error('Validation failed: ' + message); };
const ms = (start) => Math.round(performance.now() - start);

function databaseUrl(name) { const url = new URL(admin); url.pathname = '/' + name; return url.href; }
async function sql(url, text, params) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try { return await client.query(text, params); } finally { await client.end(); }
}
const suffix = randomBytes(4).toString('hex');
const primary = 'atlas_validation_' + suffix, restored = 'atlas_restored_' + suffix;

function start(name) {
  const env = { ...process.env, DATABASE_URL: databaseUrl(name), ATLAS_FRONTEND_URL: frontend, ATLAS_HOST: '127.0.0.1', PORT: String(port),
    ATLAS_DISCORD_CLIENT_ID: 'validation-only', ATLAS_DISCORD_CLIENT_SECRET: 'validation-only',
    ATLAS_DISCORD_REDIRECT_URI: 'http://127.0.0.1:' + port + '/api/v1/auth/discord/callback',
    ATLAS_ASSET_DIR: new URL('apps/web/public/', root).pathname, NODE_ENV: 'development' };
  const begin = performance.now();
  execFileSync('node', [server, '--migrate'], { env, stdio: 'inherit' });
  const migrateMs = ms(begin);
  const child = spawn('node', [server], { env, stdio: ['ignore', 'ignore', 'inherit'] });
  return { child, migrateMs, begin, ready: (async () => {
    for (let i = 0; i < 200; i++) {
      const ok = await fetch('http://127.0.0.1:' + port + '/health').then((r) => r.ok, () => false);
      if (ok) return ms(begin);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw Error('The server did not become healthy.');
  })() };
}
async function stop(instance, signal = 'SIGTERM') {
  const exited = new Promise((resolve) => instance.child.once('exit', resolve));
  instance.child.kill(signal);
  await exited;
}
function rss(pid) { return Math.round(Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)]).toString().trim()) / 1024); }

async function session(name, user) {
  const token = randomBytes(32).toString('base64url');
  await sql(databaseUrl(name), 'INSERT INTO pa_users (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [user.id, user.name]);
  await sql(databaseUrl(name), "INSERT INTO pa_sessions (digest, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')",
    [createHash('sha256').update(token).digest('base64url'), user.id]);
  return 'pa_session=' + token;
}
const api = (cookie) => async (path, method = 'GET', body) => {
  const response = await fetch('http://127.0.0.1:' + port + '/api/v1' + path, { method, headers: { cookie, origin: frontend,
    ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: response.status, body: response.status === 204 ? undefined : await response.json() };
};

const dump = mkdtempSync(join(tmpdir(), 'atlas-dump-'));
await sql(admin, 'CREATE DATABASE ' + primary);
let instance;
try {
  results.postgres = (await sql(admin, 'SHOW server_version')).rows[0].server_version;
  instance = start(primary);
  results.coldStart = { migrateMs: instance.migrateMs, healthyAfterMs: await instance.ready };
  execFileSync('node', [server, '--migrate'], { env: { ...process.env, DATABASE_URL: databaseUrl(primary) } });
  results.migrations = (await sql(databaseUrl(primary), 'SELECT name FROM pa_schema_migrations ORDER BY name')).rows.map((row) => row.name);

  const a = api(await session(primary, { id: '40000000000000001', name: 'Fictional validation administrator' }));
  const b = api(await session(primary, { id: '40000000000000002', name: 'Fictional second administrator' }));
  let begin = performance.now();
  const created = await a('/campaigns', 'POST', { scenario, visibility: 'restricted' });
  check(created.status === 201, 'import ' + JSON.stringify(created.body).slice(0, 300));
  results.import = { ms: ms(begin), records: created.body.scenario.military.records.length, features: created.body.scenario.features.length };
  const id = created.body.id;
  check((await a('/campaigns/' + id + '/members/40000000000000002', 'PUT', { role: 'admin' })).status === 204, 'grant');
  begin = performance.now();
  const loaded = await b('/campaigns/' + id);
  results.snapshotLoadMs = ms(begin);
  const differences = (x, y, path = '') => {
    if (JSON.stringify(x) === JSON.stringify(y)) return [];
    if (typeof x !== 'object' || typeof y !== 'object' || !x || !y) return [path];
    return [...new Set([...Object.keys(x), ...Object.keys(y)])].flatMap((key) => differences(x[key], y[key], path + '.' + key)).slice(0, 5);
  };
  // Membership changes are journalled (v0.9.0). The grant must be exactly one revision that adds exactly one membership
  // event and leaves every other part of the imported scenario unchanged; the second administrator must then receive
  // the same scenario as the first.
  const reference = (await a('/campaigns/' + id)).body;
  check(reference.revision === created.body.revision + 1, 'the membership grant is one journalled revision');
  const imported = created.body.scenario, granted = reference.scenario;
  check(granted.journal.length === imported.journal.length + 1, 'the membership grant adds one journal event');
  check(!differences(imported.journal, granted.journal.slice(0, imported.journal.length)).length, 'earlier journal events are unchanged');
  const grantEvent = granted.journal.at(-1);
  const grantChange = grantEvent?.changes?.[0];
  check(grantEvent?.changes?.length === 1 && grantChange.recordId === 'member:40000000000000002' && grantChange.fields?.role?.after === 'admin'
    && grantChange.fields?.role?.before === undefined && /^Campaign membership · /.test(grantEvent.summary),
  'the journal event records the administrator grant: ' + JSON.stringify(grantEvent).slice(0, 300));
  const unrelated = (scenario) => { const { journal: _journal, updatedAt: _updatedAt, ...rest } = scenario; return rest; };
  const changed = differences(unrelated(imported), unrelated(granted));
  check(!changed.length, 'unrelated scenario data is unchanged by the grant: ' + changed.join(', '));
  check(reference.play.members.some((item) => item.id === '40000000000000002' && item.role === 'admin'), 'the grant appears in the membership roster');
  const diff = differences(loaded.body.scenario, reference.scenario);
  check(!diff.length, 'round trip of the imported scenario: ' + diff.join(', '));

  // Participation: a player of one faction with a record grant submits an order, which an administrator approves.
  const playerUser = { id: '40000000000000003', name: 'Fictional validation player' };
  const p = api(await session(primary, playerUser));
  const subject = reference.scenario.military.records.find((item) => item.kind === 'ground' && item.factionId && item.position?.mode === 'independent');
  const joined = await a('/campaigns/' + id + '/operations', 'POST', { kind: 'member.save', member: { id: playerUser.id, role: 'player', factionIds: [subject.factionId] } });
  check(joined.status === 200, 'player membership ' + JSON.stringify(joined.body).slice(0, 300));
  check((await a('/campaigns/' + id + '/operations', 'POST', { kind: 'grant.save', expected: null, grant: { userId: playerUser.id, targetId: subject.id,
    scope: 'record', hierarchies: ['administrative'], effect: 'allow', rights: { view: true, edit: true, order: true } } })).status === 200, 'player grant');
  const [x, y] = subject.position.coordinates;
  const submitted = await p('/campaigns/' + id + '/player', 'POST', { kind: 'submission.save', submit: true, expected: null, payload: { kind: 'ground-movement',
    movement: { subjectId: subject.id, name: 'Validation advance', waypoints: [[x, y], [x + 0.02, y + 0.01]], modes: ['off-road'], departureAt: reference.scenario.campaign.regions[0].at } } });
  check(submitted.status === 200 && submitted.body.submissionId, 'player submission ' + JSON.stringify(submitted.body).slice(0, 300));
  check((await a('/campaigns/' + id + '/operations', 'POST', { kind: 'submission.review', id: submitted.body.submissionId, expected: submitted.body.submissionRevision, action: 'Approved' })).status === 200, 'approval');
  const participation = async (url) => ({
    roster: (await sql(url, 'SELECT campaign_id, user_id, role FROM pa_memberships ORDER BY campaign_id, user_id')).rows,
    events: (await sql(url, 'SELECT * FROM pa_membership_events ORDER BY id')).rows.map((row) => JSON.stringify(row)),
    sessions: (await sql(url, 'SELECT count(*)::int AS n FROM pa_sessions')).rows[0].n,
    ownerPlay: JSON.stringify((await a('/campaigns/' + id)).body.play),
    playerView: JSON.stringify((await p('/campaigns/' + id)).body),
    history: JSON.stringify((await a('/campaigns/' + id + '/history?limit=200')).body),
  });

  // Event stream: B listens while A edits.
  const controller = new AbortController();
  const events = [];
  const stream = await fetch('http://127.0.0.1:' + port + '/api/v1/campaigns/' + id + '/events?after=' + loaded.body.revision,
    { headers: { cookie: (await session(primary, { id: '40000000000000002', name: 'Fictional second administrator' })) }, signal: controller.signal });
  check(stream.headers.get('content-type')?.startsWith('text/event-stream'), 'event stream content type');
  void (async () => {
    const reader = stream.body.getReader(), decoder = new TextDecoder();
    try { for (;;) { const { value, done } = await reader.read(); if (done) return; events.push(decoder.decode(value)); } } catch { /* aborted */ }
  })();

  // Concurrent edits: the same record (one wins) and different records (both commit).
  const ground = created.body.scenario.military.records.filter((item) => item.kind === 'ground');
  const edit = (record, notes) => ({ kind: 'military.save', record: { ...record, notes }, expected: record.revision });
  const same = await Promise.all([a('/campaigns/' + id + '/operations', 'POST', edit(ground[0], 'A')), b('/campaigns/' + id + '/operations', 'POST', edit(ground[0], 'B'))]);
  const different = await Promise.all([a('/campaigns/' + id + '/operations', 'POST', edit(ground[1], 'A')), b('/campaigns/' + id + '/operations', 'POST', edit(ground[2], 'B'))]);
  results.concurrentEdits = { sameRecord: same.map((item) => item.status).sort(), differentRecords: different.map((item) => item.status) };
  check(results.concurrentEdits.sameRecord.join() === '200,409', 'one of two edits to one record must be rejected');
  check(different.every((item) => item.status === 200), 'edits to different records must both commit');

  // Bulk edit and server-side reversal.
  const snapshot = (await a('/campaigns/' + id)).body;
  const divisions = snapshot.scenario.military.records.filter((item) => item.kind === 'ground' && item.echelon === 'Division');
  begin = performance.now();
  const bulk = await a('/campaigns/' + id + '/operations', 'POST', { kind: 'military.bulk', request: {
    selection: { ids: [], filter: { kinds: ['ground'], echelons: ['Division'] }, branches: [] }, change: { status: 'Limited' }, reason: 'Validation',
    basis: Object.fromEntries(divisions.map((item) => [item.id, item.revision])) } });
  results.bulkEdit = { records: divisions.length, ms: ms(begin), status: bulk.status };
  check(bulk.status === 200, 'bulk edit ' + JSON.stringify(bulk.body).slice(0, 300));
  begin = performance.now();
  const reverted = await a('/campaigns/' + id + '/revert', 'POST', { revision: bulk.body.revision, reason: 'Validation reversal' });
  results.reversal = { ms: ms(begin), status: reverted.status };
  check(reverted.status === 200, 'reversal ' + JSON.stringify(reverted.body).slice(0, 300));

  // Transactional advancement: preview, then confirm; a second confirm of the same preview is rejected.
  const regionIds = snapshot.scenario.campaign.regions.map((item) => item.id);
  begin = performance.now();
  const preview = await a('/campaigns/' + id + '/advance/preview', 'POST', { regionIds, durationSeconds: 6 * 3600 });
  const previewMs = ms(begin);
  begin = performance.now();
  const confirmed = await a('/campaigns/' + id + '/advance/confirm', 'POST', { previewId: preview.body.previewId });
  results.advance = { previewMs, confirmMs: ms(begin), status: confirmed.status, secondConfirm: (await a('/campaigns/' + id + '/advance/confirm', 'POST', { previewId: preview.body.previewId })).status };
  check(confirmed.status === 200 && results.advance.secondConfirm === 409, 'advancement');

  await new Promise((resolve) => setTimeout(resolve, 3000));
  controller.abort();
  const streamed = events.join('').split('\n').filter((line) => line.startsWith('id: ')).map((line) => Number(line.slice(4)));
  results.eventStream = { revisionsDelivered: streamed.length, last: streamed.at(-1) };
  const before = (await a('/campaigns/' + id)).body;
  check(streamed.at(-1) === before.revision, 'the stream delivered every revision: ' + JSON.stringify(streamed) + ' vs ' + before.revision + ' ' + events.join('').slice(0, 300));
  results.serverRssMiB = rss(instance.child.pid);

  // Crash and restart: the committed state survives; nothing authoritative lives on the server's filesystem.
  await stop(instance, 'SIGKILL');
  instance = start(primary);
  results.restartHealthyAfterMs = await instance.ready;
  const after = (await a('/campaigns/' + id)).body;
  check(after.revision === before.revision && JSON.stringify(after.scenario) === JSON.stringify(before.scenario), 'state after restart');
  const history = (await a('/campaigns/' + id + '/history')).body.changes;
  results.historyAfterRestart = history.length;
  const participationBefore = await participation(databaseUrl(primary));
  const playerView = JSON.parse(participationBefore.playerView);
  check(playerView.restricted && playerView.play.submissions.length === 1 && playerView.play.submissions[0].status !== 'Submitted', 'the player sees the reviewed order');
  await stop(instance);

  // Backup and restore with the documented commands.
  const file = join(dump, 'campaigns.dump');
  begin = performance.now();
  execFileSync('pg_dump', ['--format=custom', '--no-owner', '--no-acl', '--file', file, databaseUrl(primary)]);
  results.backup = { pgDumpMs: ms(begin), bytes: readFileSync(file).length };
  await sql(admin, 'CREATE DATABASE ' + restored);
  begin = performance.now();
  execFileSync('pg_restore', ['--no-owner', '--no-acl', '--exit-on-error', '--dbname', databaseUrl(restored), file]);
  results.backup.pgRestoreMs = ms(begin);
  instance = start(restored);
  await instance.ready;
  const restoredExport = await a('/campaigns/' + id + '/export');
  const primaryExport = JSON.stringify(after.scenario);
  check(JSON.stringify(restoredExport.body) === primaryExport, 'restored export equals the original');
  results.backup.restoredRevision = (await a('/campaigns/' + id)).body.revision;
  // Memberships, membership journal, sessions, permissions, submission history and the player's filtered view survive.
  const participationAfter = await participation(databaseUrl(restored));
  for (const key of Object.keys(participationBefore))
    check(JSON.stringify(participationAfter[key]) === JSON.stringify(participationBefore[key]), 'restored ' + key + ' equals the original');
  results.backup.participation = { members: participationAfter.roster.length, membershipEvents: participationAfter.events.length,
    submissions: playerView.play.submissions.length, submissionStatus: playerView.play.submissions[0].status, playerViewIdentical: true };
  results.portableExportBytes = primaryExport.length;
  await stop(instance);
  instance = undefined;
  console.log(JSON.stringify(results, null, 2));
  console.log('Production validation passed.');
} finally {
  if (instance) await stop(instance, 'SIGKILL');
  rmSync(dump, { recursive: true, force: true });
  await sql(admin, 'DROP DATABASE IF EXISTS ' + primary + ' WITH (FORCE)');
  await sql(admin, 'DROP DATABASE IF EXISTS ' + restored + ' WITH (FORCE)');
}
