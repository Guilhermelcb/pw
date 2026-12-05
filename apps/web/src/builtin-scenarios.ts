import { parseScenario } from '../../../packages/domain/model.js';

declare global { interface Window { atlasJapanScenario?: unknown } }
export const japanScenarioId = 'japan-oob-1941-12-08';
export async function japanScenario() {
  const raw = window.atlasJapanScenario ?? await fetch('/scenarios/japan-1941-12-08.scenario.json').then((response) => {
    if (!response.ok) throw Error('Could not load the Japan 1941 scenario.');
    return response.json();
  });
  return parseScenario(raw);
}

/** Playable test copy of Japan 1941 with provisional gameplay values and an operational infrastructure network. */
export const playableJapanId = 'japan-oob-1941-12-08-playable';
export async function playableJapanScenario() {
  const response = await fetch('/scenarios/japan-1941-12-08.playable.scenario.json').catch(() => undefined);
  if (!response?.ok) throw Error('Could not load the playable Japan 1941 scenario. In the standalone file, import scenarios/japan-oob/japan-1941-12-08.playable.scenario.json instead.');
  return parseScenario(await response.json());
}
