#!/usr/bin/env node
/**
 * Multiplayer load test against a running server: a local production build, a container with hosting limits, or a
 * hosted deployment. Forty signed-in clients with different permissions (one owner, three administrators, players of
 * every faction with record grants, observers) load a restricted campaign, hold event streams and follow concurrent
 * edits, player submissions, batch review, a bulk edit and its reversal, a clock advancement, a reconnection storm and
 * a revocation.
 *
 *   ATLAS_LOAD_API=http://127.0.0.1:8787 ATLAS_LOAD_DATABASE_URL=postgres://... node apps/server/tools/load-test.mjs [scenario]
 *
 * ATLAS_LOAD_API        Server origin, or the frontend origin when the API sits behind the Vercel rewrite.
 * ATLAS_LOAD_ORIGIN     Value of the Origin header for writes (ATLAS_FRONTEND_URL). Defaults to ATLAS_LOAD_API.
 * ATLAS_LOAD_DATABASE_URL  The server's database. Fictional users and sessions are inserted there (no Discord) and
 *                       removed at the end. For a Render database, use its External Database URL.
 * ATLAS_LOAD_CLIENTS    Number of clients (default 40).
 * ATLAS_LOAD_CONTAINER  Optional Docker container name: its memory and CPU are sampled during the run.
 *
 * The campaign it creates is named "Load test ..." and is left in place for inspection; nothing else is changed.
 */
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';

const apiOrigin = process.env.ATLAS_LOAD_API?.replace(/\/$/, '');
const databaseUrl = process.env.ATLAS_LOAD_DATABASE_URL;
if (!apiOrigin || !databaseUrl) throw Error('Set ATLAS_LOAD_API and ATLAS_LOAD_DATABASE_URL.');
const frontend = process.env.ATLAS_LOAD_ORIGIN ?? apiOrigin;
const cookieName = apiOrigin.startsWith('https:') ? '__Host-pa_session' : 'pa_session';
const clients = Number(process.env.ATLAS_LOAD_CLIENTS ?? 40);
const container = process.env.ATLAS_LOAD_CONTAINER;
const root = new URL('../../../', import.meta.url);
const scenarioPath = process.argv[2] ?? 'scenarios/japan-oob/japan-1941-12-08.scenario.json';
const source = JSON.parse(readFileSync(new URL(scenarioPath, root), 'utf8'));
const api = apiOrigin + '/api/v1';

const round = (ms) => Math.round(ms);
const since = (start) => round(performance.now() - start);
const pct = (values, p) => values.length ? round([...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))]) : null;
const stats = (values) => ({ n: values.length, p50: pct(values, 0.5), p95: pct(values, 0.95), max: pct(values, 1) });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const check = (condition, message) => { if (!condition) throw Error('Load test failed: ' + message); };
const results = { api: apiOrigin, clients, scenario: scenarioPath, records: source.military.records.length };

// Resource sampling of the server container.
const samples = [];
// docker stats takes about two seconds per call, so it runs asynchronously and never blocks the clients.
let sampling = !!container;
const sampler = container ? (async () => {
  while (sampling) {
    const output = await new Promise((resolve) => execFile('docker', ['stats', '--no-stream', '--format', '{{.MemUsage}}|{{.CPUPerc}}', container],
      (error, stdout) => resolve(error ? undefined : stdout.toString().trim())));
    if (!output) continue;
    const [mem, cpu] = output.split('|');
    const [value, unit] = mem.split('/')[0].trim().match(/([\d.]+)(\w+)/).slice(1);
    samples.push({ mib: Number(value) * (unit.startsWith('G') ? 1024 : unit.startsWith('K') ? 1 / 1024 : 1), cpu: Number(cpu.replace('%', '')) });
  }
})() : undefined;
const resources = (from = 0) => {
  const part = samples.slice(from);
  return part.length ? { peakMiB: round(Math.max(...part.map((s) => s.mib))), meanCpuPercent: round(part.reduce((a, s) => a + s.cpu, 0) / part.length) } : undefined;
};

// Fictional users and sessions.
const db = new pg.Client({ connectionString: databaseUrl });
await db.connect();
const users = Array.from({ length: clients }, (_, i) => ({ id: String(32000000000000000n + BigInt(i)), name: 'Fictional load-test client ' + (i + 1) }));
const cookies = [];
for (const user of users) {
  const token = randomBytes(32).toString('base64url');
  await db.query('INSERT INTO pa_users (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [user.id, user.name]);
  await db.query("INSERT INTO pa_sessions (digest, user_id, expires_at) VALUES ($1, $2, now() + interval '2 hours')",
    [createHash('sha256').update(token).digest('base64url'), user.id]);
  cookies.push(cookieName + '=' + token);
}

async function send(i, path, method = 'GET', body) {
  const response = await fetch(api + path, { method, headers: { cookie: cookies[i], origin: frontend,
    ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await response.text();
  return { status: response.status, bytes: text.length, body: text ? JSON.parse(text) : undefined };
}
const ok = (result, what) => { check(result.status === 200 || result.status === 201 || result.status === 204, what + ' ' + result.status + ' ' + JSON.stringify(result.body).slice(0, 300)); return result.body; };

try {
  const health = performance.now();
  for (let i = 0; ; i++) {
    if ((await fetch(apiOrigin + '/health').then((r) => r.ok, () => false))) break;
    check(i < 240, 'the server is not healthy');
    await sleep(500);
  }
  results.healthMs = since(health);

  // Setup: restricted campaign, roles, factions and record grants.
  let begin = performance.now();
  const created = ok(await send(0, '/campaigns', 'POST', { scenario: { ...source, name: 'Load test ' + new Date().toISOString() }, visibility: 'restricted' }), 'import');
  results.importMs = since(begin);
  const id = created.id, base = '/campaigns/' + id;
  const records = created.scenario.military.records;
  const factions = [...new Set(records.map((r) => r.factionId).filter(Boolean))];
  const movable = (faction) => records.filter((r) => r.kind === 'ground' && r.factionId === faction && r.position?.mode === 'independent');
  const role = (i) => i === 0 ? 'owner' : i < 4 ? 'admin' : i < clients - 6 ? 'player' : 'observer';
  const subjects = new Map();
  begin = performance.now();
  for (let i = 1; i < clients; i++) {
    const faction = factions[i % factions.length];
    ok(await send(0, base + '/operations', 'POST', { kind: 'member.save', member: { id: users[i].id, role: role(i) === 'owner' ? 'admin' : role(i), factionIds: role(i) === 'admin' ? [] : [faction] } }), 'member');
    if (role(i) !== 'player') continue;
    const pool = movable(faction);
    const subject = pool[i % pool.length];
    subjects.set(i, subject);
    ok(await send(0, base + '/operations', 'POST', { kind: 'grant.save', expected: null, grant: { userId: users[i].id, targetId: subject.id,
      scope: 'record', hierarchies: ['administrative'], effect: 'allow', rights: { view: true, edit: true, order: true } } }), 'grant');
  }
  results.setup = { factions: factions.length, players: subjects.size, observers: 6, administrators: 3, ms: since(begin) };

  // Initial load by every client at once.
  begin = performance.now();
  const loads = await Promise.all(users.map(async (_, i) => {
    const start = performance.now();
    const snapshot = await send(i, base);
    ok(snapshot, 'load');
    return { ms: since(start), bytes: snapshot.bytes, revision: snapshot.body.revision, restricted: snapshot.body.restricted, records: snapshot.body.scenario.military.records.length };
  }));
  results.initialLoad = { wallMs: since(begin), ...stats(loads.map((l) => l.ms)),
    adminKiB: round(loads[0].bytes / 1024), playerKiB: [Math.min(...loads.slice(4).map((l) => l.bytes)), Math.max(...loads.slice(4).map((l) => l.bytes))].map((b) => round(b / 1024)),
    playerRecords: [Math.min(...loads.slice(4).map((l) => l.records)), Math.max(...loads.slice(4).map((l) => l.records))] };
  check(loads.slice(4).every((l) => l.restricted) && loads.slice(0, 4).every((l) => !l.restricted), 'restricted views for players and observers only');
  check(Math.max(...loads.slice(4).map((l) => l.records)) < records.length, 'players must not receive the full roster');

  // Event streams with per-revision arrival times.
  const arrivals = new Map();
  const streams = [];
  const open = async (i, last) => {
    const controller = new AbortController();
    const state = { controller, last, revoked: false, reset: false, opened: performance.now() };
    const response = await fetch(api + base + '/events?after=' + last, { headers: { cookie: cookies[i], 'last-event-id': String(last) }, signal: controller.signal });
    check(response.status === 200, 'stream ' + i + ' ' + response.status);
    state.firstByteMs = since(state.opened);
    void (async () => {
      const reader = response.body.getReader(), decoder = new TextDecoder();
      let buffer = '';
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          buffer += decoder.decode(value, { stream: true });
          let end;
          while ((end = buffer.indexOf('\n\n')) >= 0) {
            const block = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            const idLine = block.split('\n').find((line) => line.startsWith('id: '));
            const data = block.split('\n').find((line) => line.startsWith('data: '));
            if (!data) continue;
            const updates = JSON.parse(data.slice(6));
            if (updates.revoked) state.revoked = performance.now();
            if (updates.reset) state.reset = true;
            if (idLine) state.last = Number(idLine.slice(4));
            for (const change of updates.changes) {
              const list = arrivals.get(change.revision) ?? new Map();
              if (!list.has(i)) list.set(i, performance.now());
              arrivals.set(change.revision, list);
            }
          }
        }
      } catch { /* aborted */ }
    })();
    return state;
  };
  begin = performance.now();
  for (const [i, load] of loads.entries()) streams[i] = await open(i, load.revision);
  results.streamsOpen = { ms: since(begin), firstByte: stats(streams.map((s) => s.firstByteMs)) };

  const commits = new Map();
  const delivered = async (revisions, expectAll, timeout = 30_000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline && revisions.some((r) => (arrivals.get(r)?.size ?? 0) < (expectAll ? clients : 4))) await sleep(25);
    const times = revisions.flatMap((r) => [...(arrivals.get(r) ?? new Map()).values()].map((t) => Math.max(0, t - commits.get(r))));
    return { deliveries: times.length, adminsReached: revisions.every((r) => (arrivals.get(r)?.size ?? 0) >= 4), ...stats(times) };
  };

  // Concurrent administrator edits on records of every faction.
  const markSample = samples.length;
  const targets = records.filter((r) => r.kind === 'ground').filter((_, n) => n % 37 === 0).slice(0, 20);
  begin = performance.now();
  const writes = [];
  await Promise.all([0, 1, 2, 3].map(async (admin) => {
    for (let n = admin; n < targets.length; n += 4) {
      const start = performance.now();
      const result = ok(await send(admin, base + '/operations', 'POST', { kind: 'military.save', record: { ...targets[n], notes: 'Load test edit' }, expected: targets[n].revision }), 'edit');
      commits.set(result.revision, start);
      writes.push(since(start));
    }
  }));
  results.concurrentEdits = { writers: 4, ...stats(writes), delivery: await delivered([...commits.keys()], false) };

  // Every player submits a ground movement order; administrators review them in one batch.
  const submissions = [];
  const submitTimes = [];
  const at = created.scenario.campaign.regions[0].at;
  await Promise.all([...subjects].map(async ([i, subject]) => {
    const [x, y] = subject.position.coordinates;
    const start = performance.now();
    const result = ok(await send(i, base + '/player', 'POST', { kind: 'submission.save', submit: true, expected: null,
      payload: { kind: 'ground-movement', movement: { subjectId: subject.id, name: 'Load test advance ' + i, waypoints: [[x, y], [x + 0.02, y + 0.01]], modes: ['off-road'], departureAt: at } } }), 'submission');
    submitTimes.push(since(start));
    submissions.push({ id: result.submissionId, expected: result.submissionRevision });
  }));
  begin = performance.now();
  const items = submissions.map((s) => ({ kind: 'submission.review', id: s.id, expected: s.expected, action: 'Approved' }));
  const preview = ok(await send(1, base + '/review/batch', 'POST', { items }), 'review preview');
  const reviewPreviewMs = since(begin);
  begin = performance.now();
  const reviewed = ok(await send(1, base + '/review/batch', 'POST', { items, confirm: preview.revision }), 'review confirm');
  commits.set(reviewed.revision, begin);
  results.orders = { submissions: stats(submitTimes), batchReview: { orders: items.length, previewMs: reviewPreviewMs, confirmMs: since(begin) },
    reviewDelivery: await delivered([reviewed.revision], false) };

  // Bulk edit of every division and its reversal.
  const current = ok(await send(0, base), 'snapshot');
  const divisions = current.scenario.military.records.filter((r) => r.kind === 'ground' && r.echelon === 'Division');
  begin = performance.now();
  const bulk = ok(await send(0, base + '/operations', 'POST', { kind: 'military.bulk', request: {
    selection: { ids: [], filter: { kinds: ['ground'], echelons: ['Division'] }, branches: [] }, change: { status: 'Limited' }, reason: 'Load test',
    basis: Object.fromEntries(divisions.map((r) => [r.id, r.revision])) } }), 'bulk');
  commits.set(bulk.revision, begin);
  const bulkMs = since(begin);
  begin = performance.now();
  const reverted = ok(await send(0, base + '/revert', 'POST', { revision: bulk.revision, reason: 'Load test reversal' }), 'revert');
  commits.set(reverted.revision, begin);
  results.bulk = { records: divisions.length, ms: bulkMs, reversalMs: since(begin), delivery: await delivered([bulk.revision, reverted.revision], false) };

  // Clock advancement across every region.
  const regionIds = current.scenario.campaign.regions.map((r) => r.id);
  begin = performance.now();
  const advance = ok(await send(0, base + '/advance/preview', 'POST', { regionIds, durationSeconds: 6 * 3600 }), 'advance preview');
  const advancePreviewMs = since(begin);
  begin = performance.now();
  const advanced = ok(await send(0, base + '/advance/confirm', 'POST', { previewId: advance.previewId }), 'advance confirm');
  commits.set(advanced.revision, begin);
  results.advance = { previewMs: advancePreviewMs, confirmMs: since(begin), delivery: await delivered([advanced.revision], false) };
  results.serverDuringActivity = resources(markSample);

  // Reconnection storm: every stream drops, administrators keep editing, every client reconnects with Last-Event-ID.
  for (const stream of streams) stream.controller.abort();
  const missed = [];
  for (const record of records.filter((r) => r.kind === 'air').slice(0, 5)) {
    const latest = ok(await send(0, base), 'snapshot').scenario.military.records.find((r) => r.id === record.id);
    const result = ok(await send(0, base + '/operations', 'POST', { kind: 'military.save', record: { ...latest, notes: 'While offline' }, expected: latest.revision }), 'offline edit');
    missed.push(result.revision);
  }
  begin = performance.now();
  for (const revision of missed) commits.set(revision, begin);
  const reopened = await Promise.all(users.map((_, i) => open(i, streams[i].last)));
  reopened.forEach((stream, i) => { streams[i] = stream; });
  const reconnectOpenMs = since(begin);
  const caughtUp = await delivered(missed, false);
  check(missed.every((r) => (arrivals.get(r)?.size ?? 0) >= 4), 'administrators replay revisions missed while offline');
  // A reset tells the client to reload its snapshot and reopen the stream, as the web client does.
  const resets = streams.map((stream, i) => stream.reset ? i : -1).filter((i) => i >= 0);
  begin = performance.now();
  await Promise.all(resets.map(async (i) => { const snapshot = ok(await send(i, base), 'reload'); streams[i] = await open(i, snapshot.revision); }));
  results.reconnection = { clients, allStreamsOpenMs: reconnectOpenMs, firstByte: stats(reopened.map((s) => s.firstByteMs)), replay: caughtUp,
    resetsReloaded: resets.length, reloadWallMs: since(begin) };

  // Idle cost of forty open streams.
  const idleSample = samples.length;
  await sleep(container ? 20_000 : 3_000);
  results.idleWithStreams = resources(idleSample);

  // Revocation of a connected player.
  const revokedIndex = [...subjects.keys()][0];
  streams[revokedIndex].controller.abort();
  streams[revokedIndex] = await open(revokedIndex, ok(await send(revokedIndex, base), 'reload').revision);
  begin = performance.now();
  ok(await send(0, base + '/operations', 'POST', { kind: 'member.remove', userId: users[revokedIndex].id }), 'remove member');
  const removedAt = begin;
  for (const deadline = Date.now() + 15_000; !streams[revokedIndex].revoked && Date.now() < deadline;) await sleep(25);
  check(streams[revokedIndex].revoked, 'the removed player stream is revoked');
  const afterRevocation = await send(revokedIndex, base);
  const missing = await send(revokedIndex, '/campaigns/00000000-0000-4000-8000-000000000000');
  results.revocation = { revokedStreamAfterMs: round(streams[revokedIndex].revoked - removedAt), snapshotStatus: afterRevocation.status,
    indistinguishableFromMissing: afterRevocation.status === missing.status && JSON.stringify(afterRevocation.body) === JSON.stringify(missing.body) };
  check(results.revocation.indistinguishableFromMissing, 'a revoked campaign must look like a missing one');

  for (const stream of streams) stream.controller.abort();
  results.server = resources();
  results.campaign = id;
  console.log(JSON.stringify(results, null, 2));
  console.log('Load test passed.');
} catch (error) {
  // Report what was measured before the failure.
  console.log(JSON.stringify({ ...results, server: resources(), failed: error instanceof Error ? error.message : String(error) }, null, 2));
  process.exitCode = 1;
} finally {
  sampling = false;
  await sampler;
  await db.query('DELETE FROM pa_sessions WHERE user_id = ANY($1)', [users.map((u) => u.id)]);
  await db.end();
}
