import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newFeature, newScenario, type Scenario } from '../../../packages/domain/model.js';
import { applySharedChange } from '../../../packages/shared-campaign/records.js';
import { migrate, type Database } from '../src/db.js';
import { CampaignRepository, CampaignRepositoryError } from '../src/repository.js';
import { testDatabase } from './database.js';
import { runPlayOperation } from '../src/play.js';
import type { MemberRole } from '../../../packages/shared-campaign/play.js';

const owner = '10000000000000001';
const member = '10000000000000002';
const stranger = '10000000000000003';
let db: Database;
let repository: CampaignRepository;
let directory: string;
const account = (id: string) => ({ id, name: id === owner ? 'Owner' : 'Member' });
const grant = (actor: string, campaignId: string, memberId: string, role: MemberRole) => repository.mutate(actor, campaignId, (context) =>
  runPlayOperation(context, { kind: 'member.save', member: { id: memberId, role, factionIds: [] } }, { actor: account(actor), role: context.role,
    visibility: context.visibility, environment: async (s) => ({ at: s.campaignDate, sources: [] }), userExists: context.userName }));

function fixture() {
  const scenario = newScenario('Fictional shared campaign');
  const layerId = scenario.layers[0].id;
  scenario.features.push(
    newFeature(layerId, 'West port', { type: 'Point', coordinates: [145, 18] }, { custom: ['non-ASCII β text\u0000'] }),
    newFeature(layerId, 'East port', { type: 'Point', coordinates: [146, 18] }),
  );
  return scenario;
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'atlas-repository-'));
  db = testDatabase(directory);
  await migrate(db);
  repository = new CampaignRepository(db);
  await db.query('INSERT INTO pa_users (id, name) VALUES ($1, $2), ($3, $4), ($5, $6)',
    [owner, 'Owner', member, 'Member', stranger, 'Stranger']);
});

afterEach(async () => {
  await db.close();
  await rm(directory, { recursive: true, force: true });
});

describe('PostgreSQL campaign repository', () => {
  it('imports legacy JSON, preserves source IDs and custom properties, and recovers across restarts', async () => {
    const original = fixture();
    const campaign = await repository.create(account(owner), { ...original, schemaVersion: 6, aviation: undefined });
    expect(campaign.id).not.toBe(original.id);
    expect(campaign.scenario.id).toBe(original.id);
    expect(campaign.scenario.features[0].properties).toEqual(original.features[0].properties);
    expect(campaign.scenario.aviation.missions).toEqual([]);

    const change = await repository.mutate(owner, campaign.id, ({ scenario }) => {
      scenario.features[0].name = 'Renamed port';
      return scenario;
    });
    expect(change.revision).toBe(2);
    expect(change.rows).toHaveLength(1);
    expect(change.metadata).toBeUndefined();
    const applied = applySharedChange(campaign.scenario, change);
    expect(applied.features[0].name).toBe('Renamed port');
    expect(applied.features[1]).toBe(campaign.scenario.features[1]);
    expect(applied.military.records).toBe(campaign.scenario.military.records);

    await db.close();
    db = testDatabase(directory);
    await migrate(db);
    repository = new CampaignRepository(db);
    expect((await repository.load(owner, campaign.id))?.scenario).toEqual(applied);
    expect(await repository.updates(owner, campaign.id, 1)).toEqual({ revision: 2, changes: [change], reset: false });
    expect(await db.query('SELECT actor_id FROM pa_campaign_changes')).toEqual([{ actor_id: owner }]);
  });

  it('restricts reads to campaign members and rejects every non-administrator write', async () => {
    const restricted = await repository.create(account(owner), fixture());
    await expect(grant(owner, restricted.id, member, 'observer')).rejects.toMatchObject({ statusCode: 409 });
    const testing = await repository.create(account(owner), fixture(), 'unrestricted-testing');
    await grant(owner, testing.id, member, 'observer');
    expect(await repository.list(member)).toEqual([{
      id: testing.id, name: testing.name, revision: 2, role: 'observer', visibility: 'unrestricted-testing',
    }]);
    expect((await repository.load(member, testing.id))?.role).toBe('observer');
    expect(await repository.load(member, restricted.id)).toBeUndefined();
    expect(await repository.load(stranger, testing.id)).toBeUndefined();
    await expect(repository.updates(stranger, testing.id, 1)).rejects.toMatchObject({ statusCode: 404 });
    await expect(repository.mutate(member, testing.id, ({ scenario }) => scenario)).rejects.toMatchObject({ statusCode: 403 });
    await expect(grant(member, testing.id, stranger, 'admin')).rejects.toMatchObject({ statusCode: 403 });
    expect(await db.query('SELECT role FROM pa_membership_events ORDER BY id'))
      .toEqual([{ role: 'owner' }, { role: 'owner' }, { role: 'observer' }]);
  });

  it('checks revisions inside the commit lock and keeps separate record changes independent', async () => {
    const campaign = await repository.create(account(owner), fixture());
    await grant(owner, campaign.id, member, 'admin');
    const expected = campaign.scenario.features[0].name;
    const rename = (name: string) => ({ scenario }: { scenario: Scenario }) => {
      if (scenario.features[0].name !== expected) throw new CampaignRepositoryError(409, 'stale', 'West port changed.');
      scenario.features[0].name = name;
      return scenario;
    };
    const results = await Promise.allSettled([
      repository.mutate(owner, campaign.id, rename('First edit')),
      repository.mutate(member, campaign.id, rename('Second edit')),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find((result) => result.status === 'rejected');
    expect(failed?.reason).toMatchObject({ statusCode: 409 });

    const unrelated = await repository.mutate(member, campaign.id, ({ scenario }) => {
      expect(scenario.features[1]).toEqual(campaign.scenario.features[1]);
      scenario.features[1].name = 'Changed east port';
      return scenario;
    });
    expect(unrelated).toMatchObject({ revision: 4, rows: [{ collection: 'features', ordinal: 1 }] });
    expect(await repository.updates(member, campaign.id, 4)).toEqual({ revision: 4, changes: [], reset: false });
    await db.query('DELETE FROM pa_campaign_changes WHERE campaign_id = $1 AND revision = 3', [campaign.id]);
    expect(await repository.updates(owner, campaign.id, 1)).toEqual({ revision: 4, changes: [], reset: true });
  });

  it('rolls back rows, revisions, and change history together if storage rejects the commit', async () => {
    const campaign = await repository.create(account(owner), fixture());
    await db.query('ALTER TABLE pa_campaign_changes ADD CONSTRAINT test_reject_commit CHECK (false) NOT VALID');
    await expect(repository.mutate(owner, campaign.id, ({ scenario }) => {
      scenario.features = scenario.features.slice(1);
      scenario.name = 'Uncommitted name';
      return scenario;
    })).rejects.toThrow();
    expect(await repository.load(owner, campaign.id)).toMatchObject({ revision: 1, scenario: campaign.scenario, play: campaign.play });
    expect(await repository.updates(owner, campaign.id, 1)).toEqual({ revision: 1, changes: [], reset: false });
  });

  it('rejects invalid geometry and invalidated references before changing state', async () => {
    const original = fixture();
    const campaign = await repository.create(account(owner), original);
    await expect(repository.mutate(owner, campaign.id, ({ scenario }) => {
      scenario.features[0].geometry = { type: 'Point', coordinates: [-181, 18] };
      return scenario;
    })).rejects.toThrow();
    await expect(repository.mutate(owner, campaign.id, ({ scenario }) => {
      scenario.layers = [];
      return scenario;
    })).rejects.toThrow(/invalid layer/);
    expect(await repository.load(owner, campaign.id)).toMatchObject({ revision: 1, scenario: campaign.scenario, play: campaign.play });
  });
});
