import React, { useMemo, useState } from 'react';
import type { MilitaryRecord } from '../../../../packages/domain/military/schema.js';
import { recordLabels } from './fields.js';
import { RecordList } from '../record-list.js';

const findKinds = ['ground', 'naval', 'ship', 'air', 'installation', 'command'] as const;
/** Military search with kind, faction and echelon filters; matches names, designations, commands and factions. */
export function MilitaryFinder({ records, selected, select }: { records: MilitaryRecord[]; selected: string; select: (id: string) => void }) {
  const [kind, setKind] = useState('');
  const [faction, setFaction] = useState('');
  const [echelon, setEchelon] = useState('');
  const factions = useMemo(() => records.filter((item) => item.kind === 'faction'), [records]);
  const echelons = useMemo(() => [...new Set(records.flatMap((item) => 'echelon' in item && item.echelon && !item.kind.endsWith('template') ? [item.echelon] : []))].sort(), [records]);
  const items = useMemo(() => records.filter((item) => (kind ? item.kind === kind : findKinds.includes(item.kind as never)) &&
    (!faction || ('factionId' in item && item.factionId === faction)) && (!echelon || ('echelon' in item && item.echelon === echelon))), [records, kind, faction, echelon]);
  const names = useMemo(() => new Map(records.map((item) => [item.id, item.name])), [records]);
  return <section>
    <div className="mil-form-grid">
      <label>Kind<select value={kind} onChange={(event) => setKind(event.target.value)}><option value="">Units, installations, commands</option>
        {findKinds.map((item) => <option key={item} value={item}>{recordLabels[item]}</option>)}</select></label>
      <label>Faction<select value={faction} onChange={(event) => setFaction(event.target.value)}><option value="">All factions</option>
        {factions.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <label>Echelon<select value={echelon} onChange={(event) => setEchelon(event.target.value)}><option value="">All echelons</option>
        {echelons.map((item) => <option key={item}>{item}</option>)}</select></label>
    </div>
    <RecordList ariaLabel="Search military records" items={items} selected={selected} select={select}
      describe={(item) => [recordLabels[item.kind], 'echelon' in item ? item.echelon : undefined,
        'commandId' in item && item.commandId ? names.get(item.commandId) : undefined].filter(Boolean).join(' · ')}
      search={(item) => [item.name, item.shortName, 'designation' in item ? item.designation : undefined, item.sourceId,
        'commandId' in item && item.commandId ? names.get(item.commandId) : undefined, 'factionId' in item && item.factionId ? names.get(item.factionId) : undefined]} />
  </section>;
}

