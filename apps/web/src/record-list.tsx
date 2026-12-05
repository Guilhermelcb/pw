import React, { useMemo, useState } from 'react';

const pageSize = 35;

/** Searchable, paged list of named records. */
export function RecordList<T extends { id: string; name: string }>({ ariaLabel, items, selected, select, describe, search }: {
  ariaLabel: string; items: T[]; selected: string; select: (id: string) => void; describe?: (item: T) => string;
  search?: (item: T) => (string | undefined)[];
}) {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const matching = useMemo(() => {
    const term = query.trim().toLowerCase();
    return term ? items.filter((item) => (search ? search(item) : [item.name]).some((part) => part?.toLowerCase().includes(term))) : items;
  }, [items, query, search]);
  return <>
    <label>{ariaLabel}<input type="search" value={query} onChange={(event) => { setQuery(event.target.value); setPage(0); }} /></label>
    <div className="shared-list">
      {matching.slice(page * pageSize, (page + 1) * pageSize).map((item) => <button type="button" className="entry" key={item.id}
        aria-pressed={item.id === selected} onClick={() => select(item.id)}>{item.name}{describe && <small>{describe(item)}</small>}</button>)}
      {!matching.length && <p>No matching records.</p>}
    </div>
    {matching.length > pageSize && <div className="actions">
      <button type="button" onClick={() => setPage(page - 1)} disabled={!page}>Previous</button>
      <p>{page * pageSize + 1}–{Math.min((page + 1) * pageSize, matching.length)} of {matching.length}</p>
      <button type="button" onClick={() => setPage(page + 1)} disabled={(page + 1) * pageSize >= matching.length}>Next</button>
    </div>}
  </>;
}

