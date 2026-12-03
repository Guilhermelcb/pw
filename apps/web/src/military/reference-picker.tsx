import React, { useMemo, useState } from 'react';
import type { MilitaryRecord } from '../../../../packages/domain/military/schema.js';
import { recordLabels } from './fields.js';
import { organizationIndex, ancestry } from '../../../../packages/domain/military/organization.js';

export function ReferencePicker({ label, choices, records, value, change }: {
  label: string; choices: MilitaryRecord[]; records: MilitaryRecord[]; value: string; change: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const index = useMemo(() => organizationIndex(records), [records]);
  const options = useMemo(() => choices.filter((record) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    const faction = 'factionId' in record ? index.byId.get(record.factionId ?? '')?.name : undefined;
    return [record.name, record.shortName, record.sourceId, faction, recordLabels[record.kind],
      'designation' in record ? record.designation : undefined].some((part) => part?.toLowerCase().includes(q));
  }).slice(0, 30), [choices, query, index]);
  return <div className="reference-picker">
    <button type="button" aria-expanded={open} onClick={() => { setOpen(!open); setQuery(''); }}>
      {label} · {index.byId.get(value)?.name ?? 'Unassigned'}
    </button>
    {open && <>
      <label>Search {label.toLowerCase()}<input type="search" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      <div className="mil-tree">
        <button type="button" className="entry" onClick={() => { change(''); setOpen(false); }}>Clear {label.toLowerCase()}</button>
        {options.map((item) => <button type="button" className="entry" key={item.id} onClick={() => { change(item.id); setOpen(false); }}>
          <span>{item.name} · {recordLabels[item.kind]}</span>
          <small>{['designation' in item && item.designation, 'factionId' in item && index.byId.get(item.factionId ?? '')?.name,
            ancestry(item.id, records, 'Administrative').slice(0, -1).map((part) => part.name).join(' / '), item.sourceId ?? item.id].filter(Boolean).join(' · ')}</small>
        </button>)}
        {!options.length && <p>No matching records.</p>}
      </div>
    </>}
  </div>;
}
