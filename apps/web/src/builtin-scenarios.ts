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
