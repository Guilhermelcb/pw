import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { cpus, platform } from 'node:os';
import { expect, test } from 'vitest';
import { parseScenario } from '../../../packages/domain/model.js';
import type { SharedChange, SharedSnapshot, SharedUpdates } from '../../../packages/shared-campaign/protocol.js';
import { migrate } from '../src/db.js';
import { frontendOrigin, serverFor, signIn } from '../tests/helpers.js';
import { testDatabase } from '../tests/database.js';

const clients = 40, administrators = 4;
const japan = parseScenario(JSON.parse(readFileSync(new URL('../../../scenarios/japan-oob/japan-1941-12-08.scenario.json', import.meta.url), 'utf8')));
const round = (ms: number) => Math.round(ms * 10) / 10;
const percentile = (values: number[], p: number) => values.length ? round([...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))]) : 0;

/**
 * Forty signed-in browsers on a restricted copy of the Japan campaign: four administrators and 36 players, each with a
 * branch grant on a different command and a faction assignment. Every player receives a server-built view and its own diffs.
 */
test('Forty connected clients with restricted views and different command assignments', async () => {
  const db = testDatabase();
  await migrate(db);
  const app = serverFor(db, 2000);
  const users = Array.from({ length: clients }, (_, i) => ({ id: String(31000000000000000n + BigInt(i)), name: 'Fictional commander ' + (i + 1) }));
  const cookies = await Promise.all(users.map((user) => signIn(db, user)));
  await app.listen({ host: '127.0.0.1', port: 0 });
  const origin = 'http://127.0.0.1:' + (app.server.address() as AddressInfo).port + '/api/v1';
  const send = (i: number, path: string, method = 'GET', body?: unknown) => fetch(origin + path, { method,
    headers: { cookie: cookies[i], origin: frontendOrigin, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });

  const created = await (await send(0, '/campaigns', 'POST', { scenario: japan, visibility: 'restricted' })).json() as SharedSnapshot;
  const id = created.id;
  const records = created.scenario.military.records;
  const counts = new Map<string, number>();
  for (const record of records) if ('factionId' in record && record.factionId) counts.set(record.factionId, (counts.get(record.factionId) ?? 0) + 1);
  const faction = [...counts].sort((a, b) => b[1] - a[1])[0][0];
  const commands = records.filter((record) => record.kind === 'command' || ('echelon' in record && record.echelon === 'Division'));
  const ops: unknown[] = [];
  for (let i = 1; i < clients; i++) {
    const player = i >= administrators;
    ops.push({ kind: 'member.save', member: { id: users[i].id, role: player ? 'player' : 'admin', factionIds: player ? [faction] : [] } });
    if (player) ops.push({ kind: 'grant.save', expected: null, grant: { userId: users[i].id, targetId: commands[(i - administrators) % commands.length].id,
      scope: 'branch', hierarchies: ['administrative'], effect: 'allow', rights: { view: true, edit: true, order: true } } });
  }
  for (const op of ops) expect((await send(0, '/campaigns/' + id + '/operations', 'POST', op)).status).toBe(200);

  let started = performance.now();
  const revisions: number[] = [], sizes: number[] = [];
  const loads = await Promise.all(users.map(async (_, i) => {
    const begin = performance.now();
    const response = await send(i, '/campaigns/' + id);
    const text = await response.text();
    const snapshot = JSON.parse(text) as SharedSnapshot;
    revisions[i] = snapshot.revision;
    sizes[i] = text.length;
    if (i >= administrators) expect(snapshot.restricted).toBe(true);
    return performance.now() - begin;
  }));
  const concurrentLoadMs = round(performance.now() - started);
  // Different command assignments give different views.
  expect(new Set(sizes.slice(administrators)).size).toBeGreaterThan(1);

  const arrivals = new Map<number, number[]>();
  const controllers = await Promise.all(users.map(async (_, i) => {
    const controller = new AbortController();
    const response = await fetch(origin + '/campaigns/' + id + '/events?after=' + revisions[i], { headers: { cookie: cookies[i] }, signal: controller.signal });
    const reader = response.body!.getReader(), decoder = new TextDecoder();
    void (async () => {
      let buffer = '';
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          buffer += decoder.decode(value);
          let end;
          while ((end = buffer.indexOf('\n\n')) >= 0) {
            const data = buffer.slice(0, end).split('\n').find((line) => line.startsWith('data: '));
            buffer = buffer.slice(end + 2);
            if (!data) continue;
            const updates = JSON.parse(data.slice(6)) as SharedUpdates;
            expect(updates.reset).toBe(false);
            for (const change of updates.changes) {
              const list = arrivals.get(change.revision) ?? [];
              list.push(performance.now());
              arrivals.set(change.revision, list);
            }
          }
        }
      } catch { /* aborted */ }
    })();
    return controller;
  }));

  // Administrators rename ground formations: identity is visible to the whole faction, so every player receives the change.
  const targets = records.filter((record) => record.kind === 'ground' && 'factionId' in record && record.factionId === faction).slice(0, 20);
  const commits = new Map<number, number>();
  const writes: number[] = [];
  for (const [n, record] of targets.entries()) {
    const begin = performance.now();
    const response = await send(n % administrators, '/campaigns/' + id + '/operations', 'POST',
      { kind: 'military.save', record: { ...record, name: record.name + ' (renamed)' }, expected: record.revision });
    expect(response.status).toBe(200);
    commits.set((await response.json() as SharedChange).revision, begin);
    writes.push(performance.now() - begin);
  }
  const deadline = Date.now() + 20_000;
  while ([...commits.keys()].some((revision) => (arrivals.get(revision)?.length ?? 0) < clients) && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 25));
  controllers.forEach((controller) => controller.abort());
  const propagation = [...commits].flatMap(([revision, at]) => (arrivals.get(revision) ?? []).map((time) => Math.max(0, time - at)));
  expect(propagation).toHaveLength(commits.size * clients);

  started = performance.now();
  await send(clients - 1, '/campaigns/' + id + '/export');
  const playerExportMs = round(performance.now() - started);

  const result = {
    clients, administrators, players: clients - administrators, records: records.length, distinctCommands: Math.min(commands.length, clients - administrators),
    snapshotLoad: { concurrentWallMs: concurrentLoadMs, p50Ms: percentile(loads, 0.5), p95Ms: percentile(loads, 0.95),
      playerSnapshotKiB: { min: Math.round(Math.min(...sizes.slice(administrators)) / 1024), max: Math.round(Math.max(...sizes.slice(administrators)) / 1024) } },
    edits: { sequential: writes.length, p50Ms: percentile(writes, 0.5), p95Ms: percentile(writes, 0.95) },
    requestToDeliveryAtAllClients: { deliveries: propagation.length, p50Ms: percentile(propagation, 0.5), p95Ms: percentile(propagation, 0.95), maxMs: percentile(propagation, 1) },
    playerExportMs, processPeakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024), platform: platform(), node: process.version, cpu: cpus()[0]?.model,
  };
  console.log(JSON.stringify(result, null, 2));
  await app.close();
  await db.close();
}, 300_000);
