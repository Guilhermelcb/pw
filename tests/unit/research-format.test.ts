import { describe, expect, test } from 'vitest';
import { characteristics, toCanonical, characteristicByKey } from '../../packages/domain/catalog/dictionary.js';
import { exampleDataset } from '../../packages/domain/catalog/examples.js';
import { readResearchFile, validateResearch } from '../../packages/domain/catalog/research.js';

const dataset = (observations: unknown[], extra: Record<string, unknown> = {}) => ({
  format: 'pacific-atlas-research', formatVersion: 1, datasetId: 'test', title: 'Test',
  sources: [{ id: 'S1', citation: 'Fictional source' }],
  entries: [{ catalogId: 'aircraft:fictional-a', entityType: 'aircraft', name: 'Fictional A', observations, ...extra }],
});
const errors = (input: unknown) => validateResearch(input).issues.filter((item) => item.level === 'error').map((item) => item.message);

describe('research format', () => {
  test('the fictional example validates and converts units while keeping the original value', () => {
    const result = validateResearch(exampleDataset);
    expect(result.issues.filter((item) => item.level === 'error')).toEqual([]);
    const speed = result.entries[0].observations[0];
    expect(speed.value).toBe(250);
    expect(speed.unit).toBe('km/h');
    expect(speed.canonical).toBeCloseTo(134.989, 2);
    expect(result.entries[0].observations.find((item) => item.characteristic === 'fuelCapacityLitres')!.canonical).toBeCloseTo(363.687, 2);
  });
  test('unknown stays distinct from zero', () => {
    const result = validateResearch(dataset([
      { characteristic: 'payloadKg', value: 0, unit: 'kg', valueStatus: 'Reported', sourceIds: ['S1'], confidence: 'High' },
      { characteristic: 'combatRadiusKm', value: null, valueStatus: 'Unknown', confidence: 'Low' },
    ]));
    expect(result.issues).toEqual([]);
    expect(result.entries[0].observations.map((item) => [item.valueStatus, item.canonical])).toEqual([['Reported', 0], ['Unknown', null]]);
    expect(errors(dataset([{ characteristic: 'combatRadiusKm', value: 0, valueStatus: 'Unknown', confidence: 'Low' }]))).toEqual(['Unknown observations must have a null value.']);
    expect(errors(dataset([{ characteristic: 'combatRadiusKm', value: null, valueStatus: 'Reported', sourceIds: ['S1'], confidence: 'Low' }])))
      .toEqual(['Reported observations need a value. Use valueStatus "Unknown" for unknown values.']);
  });
  test('rejects gameplay rules, wrong entity types, missing units, unknown units, ranges and dangling sources', () => {
    expect(errors(dataset([{ characteristic: 'reserveMinutes', value: 30, unit: 'min', valueStatus: 'Reported', sourceIds: ['S1'], confidence: 'High' }])))
      .toEqual(['reserveMinutes is a gameplay rule and is not accepted from research.']);
    expect(errors(dataset([{ characteristic: 'standardTonnes', value: 30, unit: 't', valueStatus: 'Reported', sourceIds: ['S1'], confidence: 'High' }])))
      .toEqual(['standardTonnes does not apply to aircraft.']);
    expect(errors(dataset([{ characteristic: 'maximumKnots', value: 300, valueStatus: 'Reported', sourceIds: ['S1'], confidence: 'High' }]))[0]).toMatch(/needs a unit/);
    expect(errors(dataset([{ characteristic: 'maximumKnots', value: 300, unit: 'furlong/fortnight', valueStatus: 'Reported', sourceIds: ['S1'], confidence: 'High' }]))[0]).toMatch(/not accepted/);
    expect(errors(dataset([{ characteristic: 'maximumKnots', value: 3000, unit: 'kn', valueStatus: 'Reported', sourceIds: ['S1'], confidence: 'High' }]))[0]).toMatch(/outside/);
    expect(errors(dataset([{ characteristic: 'maximumKnots', value: 300, unit: 'kn', valueStatus: 'Reported', sourceIds: ['S9'], confidence: 'High' }]))).toEqual(['Unknown source ID S9.']);
    expect(errors(dataset([{ characteristic: 'maximumKnots', value: 300, unit: 'kn', valueStatus: 'Reported', confidence: 'High' }]))).toEqual(['Reported values must cite at least one source.']);
    expect(errors(dataset([{ characteristic: 'fuelConsumptionLitresPerHour', value: 100, unit: 'L/h', valueStatus: 'Reported', sourceIds: ['S1'], confidence: 'High' }])))
      .toEqual(['fuelConsumptionLitresPerHour needs conditions.speedKnots.']);
    expect(errors({ ...dataset([]), entries: [{ catalogId: 'ship-class:x', entityType: 'aircraft', name: 'X' }] })).toEqual(['ship-class:x must start with "aircraft:".']);
  });
  test('estimates without an explanation are accepted with a warning', () => {
    const result = validateResearch(dataset([{ characteristic: 'maximumKnots', value: 300, unit: 'kn', valueStatus: 'Estimate', sourceIds: [], confidence: 'Low' }]));
    expect(result.issues).toEqual([expect.objectContaining({ level: 'warning' })]);
  });
  test('CSV rows group into entries and empty values stay null', () => {
    const csv = 'catalogId,entityType,name,characteristic,value,unit,valueStatus,sourceIds,confidence\n' +
      'aircraft:fictional-a,aircraft,Fictional A,maximumKnots,300,kn,Reported,S1,High\n' +
      'aircraft:fictional-a,aircraft,Fictional A,combatRadiusKm,,,Unknown,,Low\n';
    const result = readResearchFile('fictional.csv', csv, 'id,citation\nS1,Fictional source\n');
    expect(result.issues).toEqual([]);
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].observations.map((item) => item.value)).toEqual([300, null]);
  });
  test('every characteristic is consistent', () => {
    for (const item of characteristics) {
      if (item.units) expect(item.unit, item.key).toBeDefined();
      if (item.nature === 'Gameplay rule') expect(item.research, item.key).toBe(false);
    }
    expect(toCanonical(characteristicByKey.get('vehicleFuelLitresPer100Km')!, 4, 'km/L')).toBe(25);
  });
});
