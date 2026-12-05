import type { CampaignPreview } from '../domain/campaign/advance.js';
import type { Scenario } from '../domain/model.js';

import { memberRoles, type PlayCollection, type PlayState } from './play.js';

/**
 * `restricted` (v0.9.0) gives players and observers a server-filtered read model. `unrestricted-testing` lets every
 * member read the whole campaign. `administrator-only` admits administrators only.
 */
export const visibilityModes = ['administrator-only', 'restricted', 'unrestricted-testing'] as const;
export type CampaignVisibility = typeof visibilityModes[number];
export const campaignRoles = memberRoles;
export type CampaignRole = typeof campaignRoles[number];

export interface CampaignSummary {
  id: string;
  name: string;
  revision: number;
  role: CampaignRole;
  visibility: CampaignVisibility;
}

export interface SharedSnapshot extends CampaignSummary {
  scenario: Scenario;
  play: PlayState;
  /** True when the server filtered this view for a player, an observer or an administrator's player preview. */
  restricted: boolean;
  viewer: { id: string; name: string; role: CampaignRole };
}

export const collectionNames = [
  'layers', 'features', 'orders', 'journal', 'infrastructureConditions', 'assessments', 'executions',
  'military.records', 'terrain.datasets', 'mobility.profiles', 'campaign.regions', 'campaign.schedules',
  'campaign.subjects', 'campaign.transfers', 'aviation.missions',
] as const;
export type CollectionName = typeof collectionNames[number];
export type RowCollection = CollectionName | PlayCollection;
export interface SharedRow {
  collection: RowCollection;
  id: string;
  ordinal: number;
  value: unknown | null;
}
export interface SharedChange {
  revision: number;
  /** Restricted views skip revisions that changed nothing they may see: the change applies on top of `base`. */
  base?: number;
  metadata?: Record<string, unknown>;
  rows: SharedRow[];
}
export interface SharedUpdates {
  revision: number;
  changes: SharedChange[];
  reset: boolean;
  /** The member's access ended: discard the campaign and everything received from it. */
  revoked?: boolean;
}

export type SharedAdvanceSummary = Pick<CampaignPreview, 'regions' | 'subjects' | 'airMissions' | 'resources' |
  'schedules' | 'conditionChanges' | 'pendingTransfers'>;
export interface SharedAdvancePreview {
  revision: number;
  previewId: string;
  summary: SharedAdvanceSummary;
}
