/**
 * Fictional example research data. Every value is invented to show the format; none is a historical claim.
 */
export const exampleDataset = {
  format: 'pacific-atlas-research', formatVersion: 1, dictionaryRevision: 3, datasetId: 'example-fictional-aircraft',
  title: 'Fictional example dataset (format illustration only)', preparedBy: 'Example', preparedAt: '2026-12-05',
  inventoryVersion: 'example',
  sources: [
    { id: 'S1', citation: 'Example Manual of Fictional Aircraft, Example Press, 1940, p. 12.', kind: 'Primary' },
    { id: 'S2', citation: 'A Fictional Reference Work, 2nd edition, p. 301.', kind: 'Reference work', url: 'https://example.org/fictional-reference' },
  ],
  entries: [
    {
      catalogId: 'aircraft:example-trainer', entityType: 'aircraft', name: 'Example Trainer', aliases: ['Example Trainers', 'EX-1'],
      inventoryIds: ['inv:aircraft:example-trainers'], identification: { status: 'Exact' },
      observations: [
        { characteristic: 'maximumKnots', value: 250, unit: 'km/h', valueStatus: 'Reported', conditions: { altitudeMeters: 1000 }, sourceIds: ['S1'], confidence: 'High' },
        { characteristic: 'maximumKnots', value: 240, unit: 'km/h', valueStatus: 'Reported', conditions: { altitudeMeters: 1000 }, sourceIds: ['S2'], confidence: 'Medium', note: 'The two sources disagree; both are kept.' },
        { characteristic: 'cruisingKnots', value: 110, unit: 'kn', valueStatus: 'Reported', sourceIds: ['S1'], confidence: 'High' },
        { characteristic: 'combatRadiusKm', value: null, valueStatus: 'Unknown', sourceIds: [], confidence: 'Low', note: 'No documented radius; range is not converted.' },
        { characteristic: 'fuelCapacityLitres', value: 80, unit: 'imp gal', valueStatus: 'Reported', sourceIds: ['S1'], confidence: 'High' },
        { characteristic: 'fuelConsumptionLitresPerHour', value: 60, unit: 'L/h', valueStatus: 'Reported', conditions: { speedKnots: 90 }, sourceIds: ['S1'], confidence: 'Medium' },
        { characteristic: 'fuelConsumptionLitresPerHour', value: 85, unit: 'L/h', valueStatus: 'Estimate', conditions: { speedKnots: 120 }, sourceIds: ['S1'], confidence: 'Low', note: 'Interpolated by the researcher from the manual cruise table.' },
        { characteristic: 'payloadKg', value: null, valueStatus: 'Not applicable', sourceIds: [], confidence: 'High', note: 'Unarmed trainer.' },
        { characteristic: 'availableOn', value: '1938-04-01', valueStatus: 'Reported', applicableFrom: '1938-04-01', sourceIds: ['S2'], confidence: 'Medium' },
      ],
    },
    {
      catalogId: 'aircraft:example-trainer-b', entityType: 'aircraft', name: 'Example Trainer B', variant: 'B', variantOf: 'aircraft:example-trainer',
      identification: { status: 'Probable', note: 'The order of battle does not state the sub-variant.' },
      observations: [{ characteristic: 'maximumKnots', value: 140, unit: 'kn', valueStatus: 'Reported', sourceIds: ['S2'], confidence: 'Medium' }],
    },
    {
      catalogId: 'aircraft:example-transport', entityType: 'aircraft', name: 'Example Transport', inventoryIds: ['inv:aircraft:example-transports'],
      identification: { status: 'Exact' },
      observations: [
        { characteristic: 'fuelCapacityLitres', value: 900, unit: 'L', valueStatus: 'Reported', sourceIds: ['S1'], confidence: 'High', note: 'Internal tanks only.' },
        { characteristic: 'ferryKm', value: 1400, unit: 'km', valueStatus: 'Reported', sourceIds: ['S1'], confidence: 'Medium', note: 'Internal fuel only.' },
        { characteristic: 'externalFuelCapacityLitres', value: 300, unit: 'L', valueStatus: 'Reported', conditions: { externalFuel: 'One 300 L ventral tank' }, sourceIds: ['S1'], confidence: 'Medium' },
        { characteristic: 'externalFuelRangeKm', value: 1900, unit: 'km', valueStatus: 'Reported', conditions: { externalFuel: 'One 300 L ventral tank' }, sourceIds: ['S1'], confidence: 'Medium', note: 'Total range with the tank, not an increment.' },
        { characteristic: 'externalFuelCapacityLitres', value: 600, unit: 'L', valueStatus: 'Reported', conditions: { externalFuel: 'Two 300 L wing tanks' }, sourceIds: ['S2'], confidence: 'Low', note: 'A second configuration is a separate observation.' },
        { characteristic: 'externalFuelCombatRadiusKm', value: null, valueStatus: 'Unknown', conditions: { externalFuel: 'One 300 L ventral tank' }, sourceIds: [], confidence: 'Low', note: 'No documented radius; not derived from range.' },
        { characteristic: 'passengerCapacity', value: 12, unit: 'persons', valueStatus: 'Reported', sourceIds: ['S1'], confidence: 'High', note: 'Seated troops, excluding crew.' },
        { characteristic: 'cargoCapacityKg', value: 1500, unit: 'kg', valueStatus: 'Reported', sourceIds: ['S1'], confidence: 'Medium', note: 'Freight only; not combined with passengers.' },
        { characteristic: 'payloadKg', value: null, valueStatus: 'Not applicable', sourceIds: [], confidence: 'High', note: 'Unarmed transport: no bomb load.' },
      ],
    },
    {
      catalogId: 'ship-class:example-navy:example-class', entityType: 'ship-class', name: 'Example class', inventoryIds: ['inv:ship:example-navy:example-ship-dd'],
      identification: { status: 'Exact' },
      observations: [
        { characteristic: 'standardTonnes', value: 1500, unit: 'long ton', valueStatus: 'Reported', sourceIds: ['S2'], confidence: 'High' },
        { characteristic: 'fuelCapacityTonnes', value: 400, unit: 't', valueStatus: 'Reported', sourceIds: ['S2'], confidence: 'Medium' },
        { characteristic: 'fuelConsumptionTonnesPerHour', value: 24, unit: 't/day', valueStatus: 'Reported', conditions: { speedKnots: 14 }, sourceIds: ['S2'], confidence: 'Medium' },
        { characteristic: 'enduranceNmi', value: 4000, unit: 'nmi', valueStatus: 'Reported', conditions: { speedKnots: 14 }, sourceIds: ['S2'], confidence: 'Medium' },
        { characteristic: 'lengthOverallMeters', value: 360, unit: 'ft', valueStatus: 'Reported', sourceIds: ['S2'], confidence: 'High' },
        { characteristic: 'commissioningDate', value: '1936-02-01', valueStatus: 'Reported', sourceIds: ['S2'], confidence: 'Medium', note: 'First vessel of the class.' },
        { characteristic: 'seaplaneCapacity', value: null, valueStatus: 'Not applicable', sourceIds: [], confidence: 'High', note: 'No aircraft facilities.' },
        { characteristic: 'troopCapacity', value: null, valueStatus: 'Unknown', sourceIds: [], confidence: 'Low', note: 'No documented troop lift; never 0.' },
      ],
    },
    {
      catalogId: 'installation:example-field', entityType: 'installation', name: 'Example Field', inventoryIds: ['inv:installation:example-navy:example-field-airbase'],
      identification: { status: 'Probable', note: 'Two fields existed near the town; this is the larger one.' },
      observations: [
        { characteristic: 'runwayMeters', value: 1200, unit: 'yd', valueStatus: 'Estimate', sourceIds: ['S2'], confidence: 'Low', applicableFrom: '1941-10', note: 'Scaled from a sketch map.' },
        { characteristic: 'runwaySurface', value: 'Grass', valueStatus: 'Reported', sourceIds: ['S2'], confidence: 'Medium' },
      ],
    },
  ],
};

export const exampleObservationsCsv = `catalogId,entityType,name,aliases,inventoryIds,identification,characteristic,value,unit,valueStatus,speedKnots,altitudeMeters,externalFuel,conditions,applicableFrom,sourceIds,confidence,note
aircraft:example-trainer,aircraft,Example Trainer,EX-1;Example Trainers,inv:aircraft:example-trainers,Exact,maximumKnots,250,km/h,Reported,,1000,,,,S1,High,
aircraft:example-trainer,aircraft,Example Trainer,EX-1;Example Trainers,inv:aircraft:example-trainers,Exact,combatRadiusKm,,,Unknown,,,,,,,Low,No documented radius
aircraft:example-trainer,aircraft,Example Trainer,EX-1;Example Trainers,inv:aircraft:example-trainers,Exact,fuelConsumptionLitresPerHour,60,L/h,Reported,90,,,,,S1,Medium,
aircraft:example-transport,aircraft,Example Transport,,inv:aircraft:example-transports,Exact,externalFuelRangeKm,1900,km,Reported,,,One 300 L ventral tank,,,S1,Medium,Total range with the tank
equipment:example-field-gun,equipment,Example 75 mm field gun,,inv:equipment:example-navy:artillery:75mm-guns,Probable,massKg,1100,kg,Estimate,,,,travelling order,1941,S2,Low,Basis: comparable fictional design
`;
export const exampleSourcesCsv = `id,citation,url,kind
S1,"Example Manual of Fictional Aircraft, Example Press, 1940, p. 12.",,Primary
S2,"A Fictional Reference Work, 2nd edition, p. 301.",https://example.org/fictional-reference,Reference work
`;
