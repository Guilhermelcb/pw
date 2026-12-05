import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { cpus, platform } from 'node:os';
import { expect, test } from 'vitest';
import { parseScenario } from '../../../packages/domain/model.js';
import type { SharedChange, SharedSnapshot, SharedUpdates } from '../../../packages/shared-campaign/protocol.js';
import { migrate } from '../src/db.js';
import { frontendOrigin, serverFor, signIn } from '../tests/helpers.js';
import { testDatabase } from '../tests/database.js';

const clients = 40;
// ATLAS_BENCH_SCENARIO=playable benchmarks the playable copy (configured resources, infrastructure, regional clocks).
const scenarioFile = process.env.ATLAS_BENCH_SCENARIO === 'playable' ? 'japan-1941-12-08.playable.scenario.json' : 'japan-1941-12-08.scenario.json';
const japan = parseScenario(JSON.parse(readFileSync(new URL('../../../scenarios/japan-oob/' + scenarioFile, import.meta.url), 'utf8')));
const sourceRecords = japan.military.records.length;
const round = (ms: number) => Math.round(ms * 10) / 10;
const percentile = (values: number[], p: number) => round([...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))]);

/**
 * Forty signed-in browsers hold an event stream on the 832-record Japan campaign while administrators edit and advance it.
 * PGlite (embedded PostgreSQL, one connection) stands in for a hosted database, so database figures are conservative.
 */
test('Forty connected clients on the Japan campaign', async () => {
  const db = testDatabase();
  await migrate(db);
  const app = serverFor(db, 2000);
  const users = Array.from({ length: clients }, (_, i) => ({ id: String(30000000000000000n + BigInt(i)), name: 'Fictional player ' + (i + 1) }));
  const cookies = await Promise.all(users.map((user) => signIn(db, user)));
  await app.listen({ host: '127.0.0.1', port: 0 });
  const origin = 'http://127.0.0.1:' + (app.server.address() as AddressInfo).port + '/api/v1';
  const send = (i: number, path: string, method = 'GET', body?: unknown) => fetch(origin + path, { method,
    headers: { cookie: cookies[i], origin: frontendOrigin, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });

  let started = performance.now();
  const created = await (await send(0, '/campaigns', 'POST', { scenario: japan, visibility: 'unrestricted-testing' })).json() as SharedSnapshot;
  const importMs = round(performance.now() - started);
  const id = created.id;
  for (let i = 1; i < clients; i++) {
    const response = await fetch(origin + '/campaigns/' + id + '/members/' + users[i].id, { method: 'PUT',
      headers: { cookie: cookies[0], origin: frontendOrigin, 'content-type': 'application/json' }, body: JSON.stringify({ role: i < 4 ? 'admin' : 'observer' }) });
    expect(response.status).toBe(204);
  }

  started = performance.now();
  const revisions: number[] = [];
  const loads = await Promise.all(users.map(async (_, i) => {
    const begin = performance.now();
    const snapshot = await (await send(i, '/campaigns/' + id)).json() as SharedSnapshot;
    expect(snapshot.scenario.military.records).toHaveLength(sourceRecords);
    revisions[i] = snapshot.revision;
    return performance.now() - begin;
  }));
  const concurrentLoadMs = round(performance.now() - started);

  // Every client listens; record when each revision reaches it.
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
            const block = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            const data = block.split('\n').find((line) => line.startsWith('data: '));
            if (!data) continue;
            for (const change of (JSON.parse(data.slice(6)) as SharedUpdates).changes) {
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

  const targets = created.scenario.military.records.filter((item) => item.kind === 'ground').slice(0, 40);
  const commits = new Map<number, number>();
  const writes: number[] = [];
  let conflicts = 0;
  // Four administrators each edit ten distinct records concurrently.
  await Promise.all([0, 1, 2, 3].map(async (admin) => {
    for (let n = 0; n < 10; n++) {
      const record = targets[admin * 10 + n];
      const begin = performance.now();
      const response = await send(admin, '/campaigns/' + id + '/operations', 'POST',
        { kind: 'military.save', record: { ...record, notes: 'Benchmark edit ' + n }, expected: record.revision });
      if (response.status === 409) { conflicts++; continue; }
      expect(response.status).toBe(200);
      const change = await response.json() as SharedChange;
      commits.set(change.revision, begin);
      writes.push(performance.now() - begin);
    }
  }));

  // One administrator alone, for the uncontended cost of an edit.
  const single: number[] = [];
  for (const record of created.scenario.military.records.filter((item) => item.kind === 'air').slice(0, 10)) {
    const begin = performance.now();
    const response = await send(0, '/campaigns/' + id + '/operations', 'POST', { kind: 'military.save', record: { ...record, notes: 'Single edit' }, expected: record.revision });
    commits.set((await response.json() as SharedChange).revision, begin);
    single.push(performance.now() - begin);
  }

  const regionIds = created.scenario.campaign.regions.map((item) => item.id);
  started = performance.now();
  const preview = await (await send(0, '/campaigns/' + id + '/advance/preview', 'POST', { regionIds, durationSeconds: 6 * 3600 })).json() as { previewId: string };
  const previewMs = round(performance.now() - started);
  started = performance.now();
  const confirmStart = started;
  const advanced = await (await send(0, '/campaigns/' + id + '/advance/confirm', 'POST', { previewId: preview.previewId })).json() as SharedChange;
  const confirmMs = round(performance.now() - started);
  commits.set(advanced.revision, confirmStart);

  const deadline = Date.now() + 15_000;
  while ([...commits.keys()].some((revision) => (arrivals.get(revision)?.length ?? 0) < clients) && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 25));
  controllers.forEach((controller) => controller.abort());
  const propagation = [...commits].flatMap(([revision, at]) => (arrivals.get(revision) ?? []).map((time) => Math.max(0, time - at)));
  expect(propagation).toHaveLength(commits.size * clients);

  const result = {
    clients, scenario: scenarioFile, records: sourceRecords, database: process.env.ATLAS_TEST_DATABASE_URL ? 'PostgreSQL server' : 'PGlite', importMs, snapshotLoad: { concurrentWallMs: concurrentLoadMs, p50Ms: percentile(loads, 0.5), p95Ms: percentile(loads, 0.95) },
    edits: { concurrentWriters: 4, committed: writes.length, conflicts, p50Ms: percentile(writes, 0.5), p95Ms: percentile(writes, 0.95),
      uncontendedP50Ms: percentile(single, 0.5) },
    advance: { previewMs, confirmMs },
    requestToDeliveryAtAllClients: { deliveries: propagation.length, p50Ms: percentile(propagation, 0.5), p95Ms: percentile(propagation, 0.95), maxMs: percentile(propagation, 1) },
    processPeakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024), platform: platform(), node: process.version, cpu: cpus()[0]?.model,
  };
  console.log(JSON.stringify(result, null, 2));
  await app.close();
  await db.close();
}, 300_000);
