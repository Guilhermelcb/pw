import type { CampaignPreview } from '../domain/campaign/advance.js';
import type { Scenario } from '../domain/model.js';

export const visibilityModes = ['administrator-only', 'unrestricted-testing'] as const;
export type CampaignVisibility = typeof visibilityModes[number];
export const campaignRoles = ['admin', 'member'] as const;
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
}

export const collectionNames = [
  'layers', 'features', 'orders', 'journal', 'infrastructureConditions', 'assessments', 'executions',
  'military.records', 'terrain.datasets', 'mobility.profiles', 'campaign.regions', 'campaign.schedules',
  'campaign.subjects', 'campaign.transfers', 'aviation.missions',
] as const;
export type CollectionName = typeof collectionNames[number];
export interface SharedRow {
  collection: CollectionName;
  id: string;
  ordinal: number;
  value: unknown | null;
}
export interface SharedChange {
  revision: number;
  metadata?: Record<string, unknown>;
  rows: SharedRow[];
}
export interface SharedUpdates {
  revision: number;
  changes: SharedChange[];
  reset: boolean;
}

export type SharedAdvanceSummary = Pick<CampaignPreview, 'regions' | 'subjects' | 'airMissions' | 'resources' |
  'schedules' | 'conditionChanges' | 'pendingTransfers'>;
export interface SharedAdvancePreview {
  revision: number;
  previewId: string;
  summary: SharedAdvanceSummary;
}
