import { useEffect, useRef, useState } from 'react';
import type { Feature, Layer, Scenario } from '../../../../packages/domain/model.js';
import type { BulkRequest } from '../../../../packages/domain/military/bulk.js';
import type { AdvanceRequest } from '../../../../packages/domain/campaign/advance.js';
import type { AirMission } from '../../../../packages/domain/aviation/schema.js';
import type { MissionInput } from '../../../../packages/domain/aviation/admin.js';
import type { MilitaryRecord } from '../../../../packages/domain/military/schema.js';
import type { MovementOrder } from '../../../../packages/domain/movement/schema.js';
import type { InfrastructureCondition } from '../../../../packages/domain/movement/characteristics.js';
import type { CampaignRole, CampaignVisibility, CampaignSummary, SharedAdvancePreview,
  SharedChange, SharedSnapshot, SharedUpdates } from '../../../../packages/shared-campaign/protocol.js';
import { applyPlayChange, applySharedChange } from '../../../../packages/shared-campaign/records.js';
import type { OrderPayload } from '../../../../packages/shared-campaign/play.js';

export type Session = { id: string; name: string };
export type Operation =
  | { kind: 'military.save'; record: MilitaryRecord; expected: string | null }
  | { kind: 'feature.save'; feature: Feature; expected: string | null }
  | { kind: 'order.save'; order: MovementOrder; status: 'Draft' | 'Ready'; expected: string | null }
  | { kind: 'resource.adjust'; entityId: string; resourceId: string; quantity: number; reason: string; expected: string }
  | { kind: 'air.save'; mission: MissionInput & { id?: string }; action: 'Draft' | 'Validate' | 'Schedule'; expected: string | null }
  | { kind: 'condition.save'; condition: Omit<InfrastructureCondition, 'id' | 'createdAt' | 'updatedAt' | 'revision' | 'actor'> & { id?: string };
    expected: string | null }
  | { kind: 'order.schedule'; orderId: string; departureAt: string; expected: string; reason?: string }
  | { kind: 'order.assess'; orderId: string; expected: string; requestedKnots?: number }
  // v0.8.1 shared administration (validated by the server's operation schema).
  | { kind: 'military.delete'; recordId: string; expected: string; replacementId?: string; reason?: string }
  | { kind: 'military.attach'; recordId: string; destinationId: string; frame?: 'geographic' | 'formation-local'; expected: string }
  | { kind: 'military.detach'; recordId: string; expected: string }
  | { kind: 'military.reposition'; recordId: string; coordinates: [number, number]; expected: string }
  | { kind: 'military.assign'; ids: string[]; assignment: 'Administrative' | 'Operational' | 'Command'; destinationId: string | null;
    expected: Record<string, string>; reason?: string }
  | { kind: 'military.bulk'; request: BulkRequest & { basis: Record<string, string> } }
  | { kind: 'gameplay.apply'; package: unknown; resetState: boolean; reason?: string }
  | { kind: 'gameplay.remove'; resetState: boolean; reason?: string }
  | { kind: 'catalog.apply'; catalog: unknown; entryIds?: string[]; recordIds?: string[]; links?: Record<string, string>; replaceScenarioValues?: boolean; reason?: string }
  | { kind: 'feature.delete'; featureId: string; expected: string }
  | { kind: 'features.import'; layerId: string; collection: unknown; nameField?: string }
  | { kind: 'layer.save'; layer: Layer; expected: string | null }
  | { kind: 'layer.delete'; layerId: string; expected: string }
  | { kind: 'region.save'; region: { id?: string; name: string; color?: string; boundaryFeatureId: string }; expected: string | null; reason?: string }
  | { kind: 'region.delete'; regionId: string; expected: string; reason?: string }
  | { kind: 'departure.modify'; scheduleId: string; status?: 'Scheduled' | 'Paused' | 'Cancelled'; departureAt?: string; expected: string; reason?: string }
  | { kind: 'execution.start'; orderId: string; expected: string }
  | { kind: 'execution.pause' | 'execution.cancel'; executionId: string; expected: string; reason?: string }
  | { kind: 'execution.resume'; executionId: string; expected: string }
  | { kind: 'air.cancel'; missionId: string; expected: string; reason?: string }
  | { kind: 'air.recall'; missionId: string; expected: string; reason: string }
  | { kind: 'air.recovery'; missionId: string; expected: string; recoveryId: string; alternateRecoveryId?: string; reason: string }
  | { kind: 'air.outcome'; missionId: string; expected: string; reason: string; hostId?: string;
    action: 'Returned to unit' | 'Unit rehosted' | 'Aircraft written off' | 'Recovered administratively' }
  | { kind: 'airfield.condition'; installationId: string; expected: string; condition: 'Operational' | 'Damaged' | 'Closed'; note?: string; reason: string }
  | { kind: 'resource.replenish'; entityId: string; resourceId: string; mode: 'set' | 'add' | 'fill'; quantity?: number; reason: string; expected: string }
  | { kind: 'fuel.transfer'; oilerId: string; targetIds: string[]; totalTonnes?: number; perShip?: Record<string, number>;
    expected: Record<string, string>; reason?: string }
  | { kind: 'transport.embark'; unitIds: string[]; hostId: string; expected: Record<string, string>; reason?: string }
  | { kind: 'transport.disembark'; unitIds: string[]; coordinates?: [number, number]; expected: Record<string, string>; reason?: string }
  | { kind: 'transport.convoy'; unitIds: string[]; name: string; cruisingKnots?: number; coordinates?: [number, number];
    expected: Record<string, string>; reason?: string };
export type ChangeSummary = { revision: number; actor: string; summary: string; at: string; revertedBy?: number; reversible: boolean };

/** Participation operations: administrators only, checked again on the server. */
export type PlayOperation = { kind: string; [key: string]: unknown };
export type PlayerOperation =
  | { kind: 'submission.save'; id?: string; payload: OrderPayload; submit: boolean; expected: string | null; note?: string }
  | { kind: 'submission.withdraw'; id: string; expected: string; reason?: string }
  | { kind: 'record.edit'; recordId: string; expected: string; patch: { shortName?: string; notes?: string; mapVisibility?: 'Automatic' | 'Always visible' | 'Hidden' } };
export type MovementCheck = { feasibility: string; totalMeters: number; unknownMeters: number; impassableMeters: number; movingSeconds: number;
  transitionSeconds: number; earliestDeparture: string; messages: string[] };
export type AirCheck = { feasible: boolean; departureAt: string; endAt?: string; errors: string[]; warnings: string[] };
export type BatchResult = { revision: number; results: { id: string; ok: boolean; message: string; status?: string }[] };

export function changedMission(change: SharedChange) {
  const mission = change.rows.find((row) => row.collection === 'aviation.missions' && row.value !== null)?.value;
  if (!mission) throw Error('The server did not return the saved air mission.');
  return mission as AirMission;
}

function baseURL() {
  const configured = document.querySelector<HTMLMetaElement>('meta[name="atlas-shared-api"]')?.content.trim();
  const root = configured ? new URL(configured, location.origin).href.replace(/\/$/, '') : location.origin;
  return root.endsWith('/api/v1') ? root : root + '/api/v1';
}

export class SharedError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function request<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(baseURL() + path, {
    method, credentials: 'include', signal, cache: 'no-store',
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => undefined);
    throw new SharedError(payload?.message ?? (response.status === 404
      ? 'Shared campaigns are unavailable at this address.' : 'The server returned HTTP ' + response.status + '.'), response.status);
  }
  if (response.status === 204) return undefined as T;
  if (!response.headers.get('Content-Type')?.includes('application/json'))
    throw new Error('The shared campaign server returned an unexpected response.');
  return await response.json() as T;
}

const campaignPath = (id: string) => '/campaigns/' + encodeURIComponent(id);
export const sharedAPI = {
  session: (signal?: AbortSignal) => request<Session>('/auth/session', 'GET', undefined, signal),
  login: () => baseURL() + '/auth/discord',
  logout: () => request<void>('/auth/logout', 'POST', {}),
  list: (signal?: AbortSignal) => request<{ campaigns: CampaignSummary[] }>('/campaigns', 'GET', undefined, signal),
  create: (input: { scenario: unknown } | { name: string }, visibility: CampaignVisibility) =>
    request<SharedSnapshot>('/campaigns', 'POST', { ...input, visibility }),
  snapshot: (id: string, signal?: AbortSignal) => request<SharedSnapshot>(campaignPath(id), 'GET', undefined, signal),
  export: (id: string) => request<Scenario>(campaignPath(id) + '/export'),
  operation: (id: string, operation: Operation) => request<SharedChange>(campaignPath(id) + '/operations', 'POST', operation),
  preview: (id: string, advance: AdvanceRequest) => request<SharedAdvancePreview>(campaignPath(id) + '/advance/preview', 'POST', advance),
  confirm: (id: string, previewId: string) => request<SharedChange>(campaignPath(id) + '/advance/confirm', 'POST', { previewId }),
  revert: (id: string, revision: number, reason: string) => request<SharedChange>(campaignPath(id) + '/revert', 'POST', { revision, reason }),
  history: (id: string, signal?: AbortSignal) => request<{ changes: ChangeSummary[] }>(campaignPath(id) + '/history', 'GET', undefined, signal),
  member: (id: string, userId: string, role: CampaignRole) => request<void>(campaignPath(id) + '/members/' + encodeURIComponent(userId), 'PUT', { role }),
  play: (id: string, operation: PlayOperation) => request<SharedChange>(campaignPath(id) + '/operations', 'POST', operation),
  player: (id: string, operation: PlayerOperation) =>
    request<{ revision: number; submissionId?: string; submissionRevision?: string }>(campaignPath(id) + '/player', 'POST', operation),
  assess: (id: string, payload: OrderPayload) => request<MovementCheck>(campaignPath(id) + '/player/assess', 'POST', { payload }),
  airCheck: (id: string, payload: OrderPayload) => request<AirCheck>(campaignPath(id) + '/player/air-check', 'POST', { payload }),
  batch: (id: string, items: PlayOperation[], confirm?: number) =>
    request<BatchResult | SharedChange>(campaignPath(id) + '/review/batch', 'POST', confirm === undefined ? { items } : { items, confirm }),
  playerView: (id: string, userId: string) => request<SharedSnapshot>(campaignPath(id) + '/view?as=' + encodeURIComponent(userId)),
  administration: (id: string) => request<unknown>(campaignPath(id) + '/export/administration'),
};

type Connection = 'Loading' | 'Connecting' | 'Live' | 'Reconnecting';
type SharedView = { snapshot?: SharedSnapshot; connection: Connection; problem?: unknown };

/** Subscribe from the snapshot revision so commits between loading and subscribing also arrive. */
export function useSharedCampaign(id: string) {
  const [view, setView] = useState<SharedView>({ connection: 'Loading' });
  const accept = useRef<(change: SharedChange) => void>();
  useEffect(() => {
    const requests = new AbortController();
    let current: SharedSnapshot | undefined, stream: EventSource | undefined, retry: number | undefined;
    let backoff = 500, address = 0;
    const active = () => !requests.signal.aborted;
    function publish(snapshot: SharedSnapshot, connection?: Connection) {
      current = snapshot;
      setView((old) => ({ snapshot, connection: connection ?? old.connection }));
    }
    function apply(change: SharedChange) {
      // A restricted view skips revisions with nothing visible: such a change names the revision it applies on.
      if (!current || (change.base ?? change.revision - 1) !== current.revision) return false;
      const scenario = applySharedChange(current.scenario, change);
      publish({ ...current, revision: change.revision, name: scenario.name, scenario, play: applyPlayChange(current.play, change) });
      return true;
    }
    function reconnect(full = false, problem?: unknown) {
      ++address;
      stream?.close();
      window.clearTimeout(retry);
      if (!active()) return;
      if (problem instanceof SharedError && [401, 403, 404].includes(problem.status)) {
        current = undefined;
        setView({ connection: 'Loading', problem });
        return;
      }
      setView((old) => ({ ...old, connection: 'Reconnecting', problem }));
      retry = window.setTimeout(() => void open(full), backoff);
      backoff = Math.min(backoff * 2, 8000);
    }
    function consume(batch: SharedUpdates) {
      if (batch.revoked) {
        // Access ended: drop everything this campaign sent. What was already displayed cannot be recalled.
        current = undefined;
        ++address;
        stream?.close();
        setView({ connection: 'Loading', problem: new SharedError('Your access to this campaign has ended.', 403) });
        return true;
      }
      if (!current || batch.reset) return false;
      for (const change of batch.changes) {
        if (change.revision <= current.revision) continue;
        if (!apply(change)) return false;
      }
      // A restricted view stays on its last visible revision when later revisions changed nothing it may see.
      return !batch.changes.length || current.revision >= batch.revision;
    }
    async function open(full = false) {
      const nextAddress = ++address;
      try {
        if (!current || full) {
          const snapshot = await sharedAPI.snapshot(id, requests.signal);
          if (!active() || nextAddress !== address) return;
          if (!current || snapshot.revision >= current.revision) publish(snapshot, 'Connecting');
        } else {
          const path = campaignPath(id) + '/updates?after=' + current.revision;
          const updates = await request<SharedUpdates>(path, 'GET', undefined, requests.signal);
          if (!active() || nextAddress !== address) return;
          if (!consume(updates)) { reconnect(true); return; }
        }
        if (!current) return;
        stream = new EventSource(baseURL() + campaignPath(id) + '/events?after=' + current.revision, { withCredentials: true });
        stream.onopen = () => {
          if (!active() || nextAddress !== address) return;
          backoff = 500;
          if (current) publish(current, 'Live');
        };
        stream.onmessage = (event) => {
          if (!active() || nextAddress !== address) return;
          try {
            if (!consume(JSON.parse(event.data) as SharedUpdates)) reconnect(true);
          } catch {
            reconnect(true);
          }
        };
        stream.onerror = () => {
          if (active() && nextAddress === address) reconnect();
        };
      } catch (error) {
        if (active() && nextAddress === address) reconnect(full, error);
      }
    }
    accept.current = (change) => {
      if (!active() || (current && change.revision <= current.revision)) return;
      try {
        if (!apply(change)) reconnect();
      } catch {
        reconnect(true);
      }
    };
    void open(true);
    return () => {
      accept.current = undefined;
      requests.abort();
      stream?.close();
      window.clearTimeout(retry);
    };
  }, [id]);
  return { ...view, accept };
}
