import React, { useMemo, useState } from 'react';
import type { Feature } from '../../../packages/domain/model.js';
import { Icon } from './icons.js';

const pageSize = 100;
export function FeatureList({ features, selected, select }: {
  features: Feature[];
  selected?: string;
  select: (feature: Feature) => void;
}) {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const matches = useMemo(() => {
    const term = query.trim().toLowerCase();
    return term ? features.filter((feature) => feature.name.toLowerCase().includes(term)) : features;
  }, [features, query]);
  const lastPage = Math.max(0, Math.ceil(matches.length / pageSize) - 1);
  const active = Math.min(page, lastPage);
  return <section>
    <h3>Features <small>{features.length}</small></h3>
    {(features.length > pageSize || query) && <input className="feature-search" aria-label="Find features"
      value={query} placeholder="Find features" onChange={(event) => { setQuery(event.target.value); setPage(0); }} />}
    {matches.slice(active * pageSize, (active + 1) * pageSize).map((feature) => (
      <button className={'entry ' + (feature.id === selected ? 'current' : '')} key={feature.id}
        onClick={() => select(feature)}>
        <Icon name={feature.geometry.type === 'Point' ? 'point' : feature.geometry.type.includes('Polygon') ? 'polygon' : 'line'} />
        {feature.name}
      </button>
    ))}
    {!matches.length && <p>{query ? 'No matching features.' : 'This layer has no features.'}</p>}
    {lastPage > 0 && <div className="actions">
      <button disabled={active === 0} onClick={() => setPage(active - 1)}>Previous</button>
      <span>{active + 1} / {lastPage + 1}</span>
      <button disabled={active === lastPage} onClick={() => setPage(active + 1)}>Next</button>
    </div>}
  </section>;
}
