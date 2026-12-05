import React, { useMemo, useState } from 'react';
import type { Scenario } from '../../../../packages/domain/model.js';
import { airfieldConditions, statuses, type MilitaryRecord } from '../../../../packages/domain/military/schema.js';
import type { Location } from '../../../../packages/domain/military/positions.js';
import { infrastructureConditions } from '../../../../packages/domain/movement/characteristics.js';
import { governingRegion } from '../../../../packages/domain/campaign/clocks.js';
import { adjudicationKinds, categoryLabels, confidenceLevels, contactKinds, controlledKinds, editableAttributes, hierarchies, informationCategories,
  orderKindLabels, submissionStatuses, type Audience, type CategorySet, type Hierarchy, type IntelligenceContact, type MemberRole,
  type OrderPayload, type PlaySettings, type Submission, type VisibilityRule } from '../../../../packages/shared-campaign/play.js';
import type { SharedChange, SharedSnapshot } from '../../../../packages/shared-campaign/protocol.js';
import { clock } from '../campaign/panel.js';
import { message } from '../forms.js';
import { sharedAPI, type BatchResult, type PlayOperation } from './client.js';
import { IntelList, payloadRoute, payloadSummary, SubmissionCard } from './player.js';

type Run = (operation: PlayOperation) => Promise<SharedChange | undefined>;
const roleLabels: Record<MemberRole, string> = { owner: 'Owner', admin: 'Administrator', player: 'Player', observer: 'Observer' };

function useRun(snapshot: SharedSnapshot, accept: (change: SharedChange) => void) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const run: Run = async (operation) => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      const change = await sharedAPI.play(snapshot.id, operation);
      accept(change);
      return change;
    } catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  };
  return { run, error, busy, setError };
}

function audienceLabel(s: Scenario, audience: Audience, names: Map<string, string>) {
  if (audience.type === 'everyone') return 'Everyone';
  if (audience.type === 'player') return 'Player ' + (names.get(audience.id) ?? audience.id);
  return (audience.type === 'faction' ? 'Faction ' : 'Command ') + (s.military.records.find((item) => item.id === audience.id)?.name ?? audience.id);
}

function AudiencePicker({ s, value, change, members }: { s: Scenario; value: Audience; change: (next: Audience) => void; members: { id: string; name: string }[] }) {
  const factions = s.military.records.filter((item) => item.kind === 'faction');
  const commands = s.military.records.filter((item) => item.kind === 'command');
  const choices = value.type === 'faction' ? factions : value.type === 'command' ? commands : value.type === 'player' ? members : [];
  return <div className="play-row">
    <label>Audience<select value={value.type} onChange={(event) => {
      const type = event.target.value as Audience['type'];
      change(type === 'everyone' ? { type } : { type, id: (type === 'faction' ? factions : type === 'command' ? commands : members)[0]?.id ?? '' } as Audience);
    }}>
      <option value="everyone">Everyone</option><option value="faction">Faction</option><option value="command">Command</option><option value="player">Player</option>
    </select></label>
    {value.type !== 'everyone' && <label>Audience member<select value={value.id} onChange={(event) => change({ ...value, id: event.target.value } as Audience)}>
      {choices.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select></label>}
  </div>;
}

// ---------------------------------------------------------------------------------------------------------------

export function ParticipationPanel({ snapshot, accept, preview }: { snapshot: SharedSnapshot; accept: (change: SharedChange) => void; preview: (userId: string) => void }) {
  const { scenario: s, play } = snapshot;
  const { run, error, busy } = useRun(snapshot, accept);
  const names = useMemo(() => new Map(play.members.map((item) => [item.id, item.name])), [play.members]);
  const recordName = (id: string) => s.military.records.find((item) => item.id === id)?.name ?? id;
  const factions = s.military.records.filter((item) => item.kind === 'faction');
  const targets = s.military.records.filter((item) => item.kind === 'faction' || (controlledKinds as readonly string[]).includes(item.kind));
  const [userId, setUserId] = useState('');
  const [role, setRole] = useState<MemberRole>('player');
  const [memberFactions, setMemberFactions] = useState<string[]>([]);
  const [grant, setGrant] = useState({ userId: '', targetId: '', scope: 'branch' as 'record' | 'branch', effect: 'allow' as 'allow' | 'deny',
    hierarchies: ['administrative'] as Hierarchy[], view: true, edit: false, order: true, note: '' });
  const players = play.members.filter((item) => item.role === 'player' || item.role === 'observer');
  const settings = play.settings[0];
  return <section aria-label="Players and permissions">
    <h2>Players and permissions</h2>
    {error && <p role="alert" className="error">{error}</p>}
    <details open><summary>Campaign members ({play.members.length})</summary>
      {play.members.map((member) => <div key={member.id} className="play-card" aria-label={'Member ' + member.name}>
        <strong>{member.name}</strong> <small>{roleLabels[member.role]} · {member.id}</small>
        <small>{member.factionIds.map(recordName).join(', ') || 'No faction'}</small>
        <div className="actions">
          {(member.role === 'player' || member.role === 'observer') && <button type="button" onClick={() => preview(member.id)}>Preview this player's view</button>}
          <button type="button" onClick={() => { setUserId(member.id); setRole(member.role); setMemberFactions(member.factionIds); }}>Edit assignment</button>
          {member.role !== 'owner' && <button type="button" className="danger" disabled={busy}
            onClick={() => void run({ kind: 'member.remove', userId: member.id })}>Remove member</button>}
        </div>
      </div>)}
      <form className="shared-form" aria-label="Member assignment" onSubmit={(event) => {
        event.preventDefault();
        void run({ kind: 'member.save', member: { id: userId.trim(), role, factionIds: memberFactions } });
      }}>
        <label>Atlas account ID<input value={userId} onChange={(event) => setUserId(event.target.value)} required /></label>
        <label>Campaign role<select value={role} onChange={(event) => setRole(event.target.value as MemberRole)}>
          {(['admin', 'player', 'observer'] as MemberRole[]).map((item) => <option key={item} value={item}>{roleLabels[item]}</option>)}
        </select></label>
        <fieldset><legend>Factions</legend>{factions.map((faction) => <label key={faction.id} className="check"><input type="checkbox"
          checked={memberFactions.includes(faction.id)} onChange={(event) => setMemberFactions(event.target.checked
            ? [...memberFactions, faction.id] : memberFactions.filter((item) => item !== faction.id))} /> {faction.name}</label>)}</fieldset>
        <button disabled={busy}>Save member</button>
      </form>
    </details>
    <details><summary>Control permissions ({play.grants.length})</summary>
      {play.grants.map((item) => <div key={item.id} className="play-card" aria-label="Permission grant">
        <strong>{names.get(item.userId) ?? item.userId}</strong> · {item.effect === 'deny' ? 'Exception (deny)' : 'Allow'} ·
        {' '}{item.scope === 'branch' ? 'branch of ' : ''}{recordName(item.targetId)}
        <small>{(['view', 'edit', 'order'] as const).filter((right) => item.rights[right]).join(', ') || 'no rights'}{item.scope === 'branch' ? ' · ' + item.hierarchies.join(', ') : ''}</small>
        <button type="button" className="danger" disabled={busy} onClick={() => void run({ kind: 'grant.remove', id: item.id })}>Remove grant</button>
      </div>)}
      <form className="shared-form" aria-label="New permission grant" onSubmit={(event) => {
        event.preventDefault();
        const { view, edit, order, note, ...rest } = grant;
        void run({ kind: 'grant.save', expected: null, grant: { ...rest, rights: { view, edit, order }, note: note || undefined } });
      }}>
        <label>Member<select value={grant.userId} onChange={(event) => setGrant({ ...grant, userId: event.target.value })} required>
          <option value="">Choose</option>{players.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>Target<select value={grant.targetId} onChange={(event) => setGrant({ ...grant, targetId: event.target.value })} required>
          <option value="">Choose</option>{targets.map((item) => <option key={item.id} value={item.id}>{item.name} ({item.kind})</option>)}</select></label>
        <label>Scope<select value={grant.scope} onChange={(event) => setGrant({ ...grant, scope: event.target.value as 'record' })}>
          <option value="branch">Branch (inherits through command relationships)</option><option value="record">This record only</option></select></label>
        {grant.scope === 'branch' && <fieldset><legend>Follow hierarchies</legend>{hierarchies.map((item) => <label key={item} className="check">
          <input type="checkbox" checked={grant.hierarchies.includes(item)} onChange={(event) => setGrant({ ...grant, hierarchies: event.target.checked
            ? [...grant.hierarchies, item] : grant.hierarchies.filter((entry) => entry !== item) })} /> {item}</label>)}</fieldset>}
        <label>Effect<select value={grant.effect} onChange={(event) => setGrant({ ...grant, effect: event.target.value as 'allow' })}>
          <option value="allow">Allow</option><option value="deny">Explicit exception (deny)</option></select></label>
        <fieldset><legend>Rights</legend>{(['view', 'edit', 'order'] as const).map((right) => <label key={right} className="check">
          <input type="checkbox" checked={grant[right]} onChange={(event) => setGrant({ ...grant, [right]: event.target.checked })} /> {right}</label>)}</fieldset>
        <label>Note<input value={grant.note} onChange={(event) => setGrant({ ...grant, note: event.target.value })} /></label>
        <button disabled={busy || !grant.userId || !grant.targetId}>Save grant</button>
      </form>
    </details>
    <VisibilityRules snapshot={snapshot} run={run} busy={busy} names={names} />
    {settings && <SettingsForm key={settings.updatedAt} settings={settings} run={run} busy={busy} />}
  </section>;
}

function CategoryEditor({ value, change, categories = informationCategories }: {
  value: CategorySet; change: (next: CategorySet) => void; categories?: readonly (keyof CategorySet)[];
}) {
  return <div className="play-categories">{categories.map((key) => <label key={key}>{categoryLabels[key]}<select value={value[key] === undefined ? '' : String(value[key])}
    onChange={(event) => {
      const next = { ...value };
      if (event.target.value === '') delete next[key]; else next[key] = event.target.value === 'true';
      change(next);
    }}><option value="">Inherit</option><option value="true">Show</option><option value="false">Hide</option></select></label>)}</div>;
}

function VisibilityRules({ snapshot, run, busy, names }: { snapshot: SharedSnapshot; run: Run; busy: boolean; names: Map<string, string> }) {
  const { scenario: s, play } = snapshot;
  const [audience, setAudience] = useState<Audience>({ type: 'faction', id: s.military.records.find((item) => item.kind === 'faction')?.id ?? '' });
  const [target, setTarget] = useState<{ type: VisibilityRule['target']['type']; id: string }>({ type: 'record', id: '' });
  const [categories, setCategories] = useState<CategorySet>({});
  const [note, setNote] = useState('');
  const members = play.members.filter((item) => item.role === 'player' || item.role === 'observer');
  const targetChoices = target.type === 'layer' ? s.layers : target.type === 'faction' ? s.military.records.filter((item) => item.kind === 'faction')
    : s.military.records.filter((item) => item.kind !== 'faction' && item.kind !== 'diplomacy');
  const describe = (rule: VisibilityRule) => rule.target.type === 'all' ? 'All records'
    : rule.target.type + ' ' + (s.military.records.find((item) => item.id === (rule.target as { id: string }).id)?.name ?? s.layers.find((item) => item.id === (rule.target as { id: string }).id)?.name ?? (rule.target as { id: string }).id);
  return <details><summary>Information visibility ({play.rules.length})</summary>
    <p className="hint">The most specific rule wins: a record over a branch over a faction; then a player over a command over a faction. Map layer toggles never reveal hidden data.</p>
    {play.rules.map((rule) => <div key={rule.id} className="play-card" aria-label="Visibility rule">
      <strong>{audienceLabel(s, rule.audience, names)}</strong> · {describe(rule)}
      <small>{Object.entries(rule.categories).map(([key, on]) => categoryLabels[key as keyof typeof categoryLabels] + (on ? ' shown' : ' hidden')).join(', ')}</small>
      {rule.note && <small>{rule.note}</small>}
      <button type="button" className="danger" disabled={busy} onClick={() => void run({ kind: 'rule.remove', id: rule.id })}>Remove rule</button>
    </div>)}
    <form className="shared-form" aria-label="New visibility rule" onSubmit={(event) => {
      event.preventDefault();
      const ruleTarget = target.type === 'all' ? { type: 'all' } : target.type === 'branch' ? { type: 'branch', id: target.id, hierarchies: ['administrative'] } : target;
      void run({ kind: 'rule.save', expected: null, rule: { audience, target: ruleTarget, categories, note: note || undefined } });
    }}>
      <AudiencePicker s={s} value={audience} change={setAudience} members={members} />
      <label>Applies to<select value={target.type} onChange={(event) => setTarget({ type: event.target.value as 'record', id: '' })}>
        <option value="record">One record</option><option value="branch">A branch</option><option value="faction">A faction's records</option>
        <option value="layer">A map layer</option><option value="all">All records</option></select></label>
      {target.type !== 'all' && <label>Target<select value={target.id} onChange={(event) => setTarget({ ...target, id: event.target.value })} required>
        <option value="">Choose</option>{targetChoices.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
      <CategoryEditor value={categories} change={setCategories} categories={target.type === 'layer' ? ['geography'] : informationCategories} />
      <label>Note<input value={note} onChange={(event) => setNote(event.target.value)} /></label>
      <button disabled={busy}>Save visibility rule</button>
    </form>
  </details>;
}

function SettingsForm({ settings, run, busy }: { settings: PlaySettings; run: Run; busy: boolean }) {
  const [draft, setDraft] = useState(settings);
  const toggle = (list: string[], item: string, on: boolean) => on ? [...new Set([...list, item])] : list.filter((entry) => entry !== item);
  return <details><summary>Defaults and order rules</summary>
    <form className="shared-form" aria-label="Participation settings" onSubmit={(event) => {
      event.preventDefault();
      void run({ kind: 'settings.save', settings: Object.fromEntries(Object.entries(draft).filter(([key]) => key !== 'id' && key !== 'updatedAt')) });
    }}>
      <h3>Own faction, outside the player's command</h3><CategoryEditor value={draft.ownFaction} change={(ownFaction) => setDraft({ ...draft, ownFaction })} />
      <h3>Allied factions</h3><CategoryEditor value={draft.allied} change={(allied) => setDraft({ ...draft, allied })} />
      <h3>Campaign-wide information</h3><CategoryEditor value={draft.campaign} change={(campaign) => setDraft({ ...draft, campaign })}
        categories={['infrastructure', 'clocks', 'administrativeEvents', 'geography']} />
      <fieldset><legend>Players may revise orders when</legend>{submissionStatuses.slice(0, 5).map((status) => <label key={status} className="check">
        <input type="checkbox" checked={draft.reviseWhen.includes(status)} onChange={(event) => setDraft({ ...draft,
          reviseWhen: toggle(draft.reviseWhen, status, event.target.checked) as PlaySettings['reviseWhen'] })} /> {status}</label>)}</fieldset>
      <fieldset><legend>Players may withdraw orders when</legend>{submissionStatuses.slice(0, 7).map((status) => <label key={status} className="check">
        <input type="checkbox" checked={draft.withdrawWhen.includes(status)} onChange={(event) => setDraft({ ...draft,
          withdrawWhen: toggle(draft.withdrawWhen, status, event.target.checked) as PlaySettings['withdrawWhen'] })} /> {status}</label>)}</fieldset>
      <fieldset><legend>Attributes players may edit directly</legend>{editableAttributes.map((key) => <label key={key} className="check">
        <input type="checkbox" checked={draft.editableAttributes.includes(key)} onChange={(event) => setDraft({ ...draft,
          editableAttributes: toggle(draft.editableAttributes, key, event.target.checked) as PlaySettings['editableAttributes'] })} /> {key}</label>)}</fieldset>
      <button disabled={busy}>Save settings</button>
    </form>
  </details>;
}

// ---------------------------------------------------------------------------------------------------------------

const emptyContact = () => ({ title: '', reportedPosition: undefined as Location | undefined, accuracyKm: 5, observedAt: '', estimatedIdentity: '',
  estimatedKind: 'Unknown' as IntelligenceContact['estimatedKind'], estimatedSize: '', confidence: 'Possible' as IntelligenceContact['confidence'],
  source: '', disclosed: '', adminNotes: '', linkedRecordId: '', audience: [] as Audience[] });

export function IntelligencePanel({ snapshot, accept, locate, setPicker, selected, select }: {
  snapshot: SharedSnapshot; accept: (change: SharedChange) => void; locate: (point: Location) => void;
  setPicker: (handler?: (point: Location) => void) => void; selected: string; select: (id: string) => void;
}) {
  const { scenario: s, play } = snapshot;
  const { run, error, busy } = useRun(snapshot, accept);
  const [form, setForm] = useState(emptyContact);
  const [editing, setEditing] = useState<IntelligenceContact>();
  const [action, setAction] = useState<'Reported' | 'Updated' | 'Corrected' | 'Revealed'>('Reported');
  const [note, setNote] = useState('');
  const factions = s.military.records.filter((item) => item.kind === 'faction');
  const names = useMemo(() => new Map(play.members.map((item) => [item.id, item.name])), [play.members]);
  const members = play.members.filter((item) => item.role === 'player' || item.role === 'observer');
  const [audience, setAudience] = useState<Audience>({ type: 'faction', id: factions[0]?.id ?? '' });
  function edit(contact?: IntelligenceContact) {
    setEditing(contact);
    setAction(contact ? 'Updated' : 'Reported');
    setForm(contact ? { title: contact.title, reportedPosition: contact.reportedPosition, accuracyKm: contact.accuracyKm ?? 0,
      observedAt: contact.observedAt.slice(0, 16), estimatedIdentity: contact.estimatedIdentity ?? '', estimatedKind: contact.estimatedKind,
      estimatedSize: contact.estimatedSize ?? '', confidence: contact.confidence, source: contact.source ?? '',
      disclosed: Object.entries(contact.disclosed).map(([key, value]) => key + ': ' + value).join('\n'), adminNotes: contact.adminNotes ?? '',
      linkedRecordId: contact.linkedRecordId ?? '', audience: contact.audience } : { ...emptyContact(), observedAt: s.campaignDate.slice(0, 16) });
  }
  const set = (patch: Partial<ReturnType<typeof emptyContact>>) => setForm((old) => ({ ...old, ...patch }));
  return <>
    <IntelList contacts={play.intelligence} selected={selected} select={select} locate={locate}>
      {(() => {
        const contact = play.intelligence.find((item) => item.id === selected)!;
        return <>
          <p className="hint">For: {contact.audience.map((item) => audienceLabel(s, item, names)).join(', ')}</p>
          {contact.adminNotes && <p className="hint">Umpire notes: {contact.adminNotes}</p>}
          {contact.linkedRecordId && <p className="hint">Linked to {s.military.records.find((item) => item.id === contact.linkedRecordId)?.name ?? contact.linkedRecordId} (never shown to players and never moved with it)</p>}
          <div className="actions">
            <button type="button" onClick={() => edit(contact)}>Update or correct</button>
            {contact.status === 'Active' && <button type="button" className="danger" disabled={busy}
              onClick={() => void run({ kind: 'intel.withdraw', id: contact.id, expected: contact.revision, note: 'Withdrawn by the umpire.' })}>Withdraw contact</button>}
          </div>
        </>;
      })()}
    </IntelList>
    <section aria-label="Intelligence editor">
      {error && <p role="alert" className="error">{error}</p>}
      <button type="button" onClick={() => edit()}>New intelligence contact</button>
      {form.observedAt && <form className="shared-form" aria-label="Intelligence contact form" onSubmit={(event) => {
        event.preventDefault();
        const disclosed = Object.fromEntries(form.disclosed.split('\n').map((line) => line.split(':')).filter((parts) => parts.length > 1 && parts[0].trim())
          .map(([key, ...rest]) => [key.trim(), rest.join(':').trim()]));
        const contact = { id: editing?.id, title: form.title, reportedPosition: form.reportedPosition, accuracyKm: form.accuracyKm,
          observedAt: new Date(form.observedAt + 'Z').toISOString(), estimatedIdentity: form.estimatedIdentity || undefined, estimatedKind: form.estimatedKind,
          estimatedSize: form.estimatedSize || undefined, confidence: form.confidence, source: form.source || undefined, disclosed,
          adminNotes: form.adminNotes || undefined, linkedRecordId: form.linkedRecordId || undefined, audience: form.audience };
        void run({ kind: 'intel.save', contact, action, note: note || undefined, expected: editing?.revision ?? null }).then((change) => {
          if (change) { setForm(emptyContact()); setEditing(undefined); setNote(''); }
        });
      }}>
        <h3>{editing ? 'Update contact' : 'New contact'}</h3>
        <label>Title<input value={form.title} onChange={(event) => set({ title: event.target.value })} required /></label>
        <fieldset><legend>Audiences</legend>
          {form.audience.map((item, index) => <p key={index}>{audienceLabel(s, item, names)} <button type="button"
            onClick={() => set({ audience: form.audience.filter((_, other) => other !== index) })}>Remove</button></p>)}
          <AudiencePicker s={s} value={audience} change={setAudience} members={members} />
          <button type="button" onClick={() => set({ audience: [...form.audience, audience] })}>Add audience</button>
        </fieldset>
        <div className="play-row">
          <label>Longitude<input type="number" step="any" value={form.reportedPosition?.[0] ?? ''} onChange={(event) =>
            set({ reportedPosition: [Number(event.target.value), form.reportedPosition?.[1] ?? 0] })} /></label>
          <label>Latitude<input type="number" step="any" value={form.reportedPosition?.[1] ?? ''} onChange={(event) =>
            set({ reportedPosition: [form.reportedPosition?.[0] ?? 0, Number(event.target.value)] })} /></label>
        </div>
        <button type="button" onClick={() => setPicker((point) => { set({ reportedPosition: point }); setPicker(undefined); })}>Pick reported position on the map</button>
        <label>Accuracy (km)<input type="number" min={0} step="any" value={form.accuracyKm} onChange={(event) => set({ accuracyKm: Number(event.target.value) })} /></label>
        <label>Observed at (UTC)<input type="datetime-local" value={form.observedAt} onChange={(event) => set({ observedAt: event.target.value })} required /></label>
        <label>Estimated identity<input value={form.estimatedIdentity} onChange={(event) => set({ estimatedIdentity: event.target.value })} /></label>
        <label>Estimated type<select value={form.estimatedKind} onChange={(event) => set({ estimatedKind: event.target.value as typeof form.estimatedKind })}>
          {contactKinds.map((item) => <option key={item}>{item}</option>)}</select></label>
        <label>Estimated size<input value={form.estimatedSize} onChange={(event) => set({ estimatedSize: event.target.value })} /></label>
        <label>Confidence<select value={form.confidence} onChange={(event) => set({ confidence: event.target.value as typeof form.confidence })}>
          {confidenceLevels.map((item) => <option key={item}>{item}</option>)}</select></label>
        <label>Source<input value={form.source} onChange={(event) => set({ source: event.target.value })} /></label>
        <label>Disclosed characteristics (one "name: value" per line)<textarea value={form.disclosed} onChange={(event) => set({ disclosed: event.target.value })} /></label>
        <label>Umpire notes (never sent to players)<textarea value={form.adminNotes} onChange={(event) => set({ adminNotes: event.target.value })} /></label>
        <label>Linked record (umpires only)<select value={form.linkedRecordId} onChange={(event) => set({ linkedRecordId: event.target.value })}>
          <option value="">None</option>{s.military.records.filter((item) => item.kind !== 'faction' && item.kind !== 'diplomacy')
            .map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        {editing && <label>Change type<select value={action} onChange={(event) => setAction(event.target.value as typeof action)}>
          <option>Updated</option><option>Corrected</option><option>Revealed</option></select></label>}
        <label>History note<input value={note} onChange={(event) => setNote(event.target.value)} /></label>
        <div className="actions">
          <button type="button" onClick={() => { setForm(emptyContact()); setEditing(undefined); }}>Discard</button>
          <button className="primary" disabled={busy || !form.audience.length}>{editing ? 'Save contact update' : 'Disclose contact'}</button>
        </div>
      </form>}
    </section>
  </>;
}

// ---------------------------------------------------------------------------------------------------------------

type Filters = { player: string; faction: string; command: string; formation: string; kind: string; status: string; region: string; from: string; to: string };
const openStatuses = new Set(['Submitted', 'Under review', 'Revision requested', 'Reversed']);

function departure(payload: OrderPayload) {
  if (payload.kind === 'ground-movement' || payload.kind === 'naval-movement') return payload.movement.departureAt;
  if (payload.kind === 'air-mission') return payload.mission.departureAt;
}

export function ReviewQueue({ snapshot, accept, showRoute }: { snapshot: SharedSnapshot; accept: (change: SharedChange) => void; showRoute: (points?: Location[]) => void }) {
  const { scenario: s, play } = snapshot;
  const { run, error, busy, setError } = useRun(snapshot, accept);
  const [filters, setFilters] = useState<Filters>({ player: '', faction: '', command: '', formation: '', kind: '', status: 'open', region: '', from: '', to: '' });
  const [selected, setSelected] = useState('');
  const [response, setResponse] = useState('');
  const [acknowledgement, setAcknowledgement] = useState('');
  const [modifiedDeparture, setModifiedDeparture] = useState('');
  const [batch, setBatch] = useState<Set<string>>(new Set());
  const [batchAction, setBatchAction] = useState<'Approved' | 'Rejected' | 'Under review'>('Approved');
  const [batchPreview, setBatchPreview] = useState<BatchResult>();
  const byId = useMemo(() => new Map(s.military.records.map((item) => [item.id, item])), [s.military.records]);
  const ancestors = (id: string) => {
    const result: string[] = [];
    for (let current = byId.get(id), depth = 0; current && depth < 64; depth++) {
      result.push(current.id);
      const parent = 'parentId' in current ? current.parentId : undefined;
      current = parent ? byId.get(parent) : undefined;
    }
    return result;
  };
  const players = [...new Map(play.submissions.map((item) => [item.playerId, item.playerName]))];
  const items = play.submissions.filter((item) => {
    const payload = item.revisions.at(-1)!.payload;
    const when = departure(payload);
    if (filters.status === 'open' ? !openStatuses.has(item.status) : filters.status && item.status !== filters.status) return false;
    if (filters.player && item.playerId !== filters.player) return false;
    if (filters.faction && !item.factionIds.includes(filters.faction)) return false;
    if (filters.kind && item.kind !== filters.kind) return false;
    if (filters.formation && !item.subjectIds.includes(filters.formation)) return false;
    if (filters.command && !item.subjectIds.some((subject) => ancestors(subject).includes(filters.command))) return false;
    if (filters.region && !item.subjectIds.some((subject) => governingRegion(s, subject)?.id === filters.region)) return false;
    if (filters.from && (!when || when < new Date(filters.from + 'Z').toISOString())) return false;
    if (filters.to && (!when || when > new Date(filters.to + 'Z').toISOString())) return false;
    return true;
  }).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  const set = (patch: Partial<Filters>) => setFilters((old) => ({ ...old, ...patch }));
  const review = (item: Submission, action: 'Under review' | 'Revision requested' | 'Approved' | 'Rejected', payload?: OrderPayload) =>
    void run({ kind: 'submission.review', id: item.id, expected: item.revision, action, response: response || undefined, payload,
      acknowledgement: acknowledgement || undefined }).then((change) => { if (change) { setResponse(''); setAcknowledgement(''); setModifiedDeparture(''); } });
  function modified(payload: OrderPayload): OrderPayload | undefined {
    if (!modifiedDeparture) return;
    const at = new Date(modifiedDeparture + 'Z').toISOString();
    if (payload.kind === 'ground-movement' || payload.kind === 'naval-movement') return { ...payload, movement: { ...payload.movement, departureAt: at } };
    if (payload.kind === 'air-mission') return { ...payload, mission: { ...payload.mission, departureAt: at } };
  }
  const batchItems = () => play.submissions.filter((item) => batch.has(item.id)).map((item) => ({ kind: 'submission.review', id: item.id, expected: item.revision,
    action: batchAction, response: response || undefined }));
  return <section aria-label="Review queue">
    <h2>Review queue</h2>
    <div className="play-filters">
      <label>Status<select value={filters.status} onChange={(event) => set({ status: event.target.value })}>
        <option value="open">Awaiting decision</option><option value="">All</option>{submissionStatuses.map((item) => <option key={item}>{item}</option>)}</select></label>
      <label>Player<select value={filters.player} onChange={(event) => set({ player: event.target.value })}>
        <option value="">All players</option>{players.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
      <label>Faction<select value={filters.faction} onChange={(event) => set({ faction: event.target.value })}>
        <option value="">All factions</option>{s.military.records.filter((item) => item.kind === 'faction').map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <label>Command<select value={filters.command} onChange={(event) => set({ command: event.target.value })}>
        <option value="">All commands</option>{s.military.records.filter((item) => item.kind === 'command').map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <label>Formation<select value={filters.formation} onChange={(event) => set({ formation: event.target.value })}>
        <option value="">All formations</option>{[...new Set(play.submissions.flatMap((item) => item.subjectIds))].map((id) => <option key={id} value={id}>{byId.get(id)?.name ?? id}</option>)}</select></label>
      <label>Order type<select value={filters.kind} onChange={(event) => set({ kind: event.target.value })}>
        <option value="">All types</option>{Object.entries(orderKindLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <label>Region<select value={filters.region} onChange={(event) => set({ region: event.target.value })}>
        <option value="">All regions</option>{s.campaign.regions.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <label>Departure from<input type="datetime-local" value={filters.from} onChange={(event) => set({ from: event.target.value })} /></label>
      <label>Departure to<input type="datetime-local" value={filters.to} onChange={(event) => set({ to: event.target.value })} /></label>
    </div>
    {error && <p role="alert" className="error">{error}</p>}
    <div className="play-cards">
      {items.map((item) => {
        const payload = item.revisions.at(-1)!.payload;
        return <div key={item.id} className="play-batch">
          <input type="checkbox" aria-label={'Select ' + payloadSummary(s, payload) + ' for batch review'} checked={batch.has(item.id)} onChange={(event) => {
            const next = new Set(batch);
            if (event.target.checked) next.add(item.id); else next.delete(item.id);
            setBatch(next); setBatchPreview(undefined);
          }} />
          <SubmissionCard s={s} item={item} selected={item.id === selected} select={() => {
            setSelected(item.id === selected ? '' : item.id);
            showRoute(item.id === selected ? undefined : payloadRoute(payload));
          }}>
            {item.status === 'Reversed' && <p className="hint">An administrative reversal removed the approved operation. Approve again to recreate it,
              request a revision, or reject the order to close it. {item.history.at(-1)?.note}</p>}
            <p>From {item.playerName} · factions {item.factionIds.map((id) => byId.get(id)?.name ?? id).join(', ') || 'none'}</p>
            <OrderDetails s={s} payload={payload} />
            <label>Response to the player<textarea value={response} onChange={(event) => setResponse(event.target.value)} /></label>
            {(payload.kind === 'ground-movement' || payload.kind === 'naval-movement' || payload.kind === 'air-mission') &&
              <label>Modify departure (UTC)<input type="datetime-local" value={modifiedDeparture} onChange={(event) => setModifiedDeparture(event.target.value)} /></label>}
            {(payload.kind === 'ground-movement' || payload.kind === 'naval-movement') &&
              <label>Acknowledge route warnings with this reason<input value={acknowledgement} onChange={(event) => setAcknowledgement(event.target.value)} /></label>}
            <div className="actions">
              {item.status === 'Submitted' && <button type="button" disabled={busy} onClick={() => review(item, 'Under review')}>Start review</button>}
              <button type="button" disabled={busy} onClick={() => review(item, 'Revision requested')}>Request revision</button>
              <button type="button" className="danger" disabled={busy} onClick={() => review(item, 'Rejected')}>Reject</button>
              <button type="button" className="primary" disabled={busy} onClick={() => review(item, 'Approved', modified(payload))}>
                {modifiedDeparture ? 'Approve with modification' : 'Approve'}</button>
            </div>
          </SubmissionCard>
        </div>;
      })}
      {!items.length && <p>No orders match these filters.</p>}
    </div>
    {batch.size > 0 && <section aria-label="Batch review">
      <h3>Batch review ({batch.size})</h3>
      <label>Decision for every selected order<select value={batchAction} onChange={(event) => { setBatchAction(event.target.value as typeof batchAction); setBatchPreview(undefined); }}>
        <option>Approved</option><option>Rejected</option><option>Under review</option></select></label>
      <div className="actions">
        <button type="button" disabled={busy} onClick={async () => {
          setError('');
          try { setBatchPreview(await sharedAPI.batch(snapshot.id, batchItems()) as BatchResult); } catch (failure) { setError(message(failure)); }
        }}>Preview batch</button>
        {batchPreview && <button type="button" className="primary" disabled={busy || batchPreview.results.some((item) => !item.ok)} onClick={async () => {
          setError('');
          try {
            accept(await sharedAPI.batch(snapshot.id, batchItems(), batchPreview.revision) as SharedChange);
            setBatch(new Set()); setBatchPreview(undefined);
          } catch (failure) { setError(message(failure)); setBatchPreview(undefined); }
        }}>Confirm batch</button>}
      </div>
      {batchPreview?.results.map((result) => <p key={result.id} className={result.ok ? '' : 'error'}>
        {payloadSummary(s, play.submissions.find((item) => item.id === result.id)!.revisions.at(-1)!.payload)} · {result.ok ? 'OK' : 'Blocked'} · {result.message}</p>)}
    </section>}
  </section>;
}

function OrderDetails({ s, payload }: { s: Scenario; payload: OrderPayload }) {
  const name = (id: string) => s.military.records.find((item) => item.id === id)?.name ?? id;
  if (payload.kind === 'ground-movement' || payload.kind === 'naval-movement') {
    const movement = payload.movement;
    return <details open><summary>Route</summary>
      <p>{name(movement.subjectId)} · {movement.waypoints.length} points · modes {[...new Set(movement.modes)].join(', ')} · departs {clock(movement.departureAt)}
        {movement.requestedKnots ? ' · ' + movement.requestedKnots + ' kn' : ''}</p>
      {movement.notes && <p>{movement.notes}</p>}
    </details>;
  }
  if (payload.kind === 'air-mission') {
    const mission = payload.mission;
    return <details open><summary>Aircraft and route</summary>
      <p>{mission.type} · {name(mission.originId)} → {name(mission.recoveryId)} · departs {clock(mission.departureAt)} · {mission.waypoints.length} waypoints</p>
      {mission.allocations.map((item, index) => <p key={index}>{item.quantity} × {item.templateId} from {name(item.unitId)}</p>)}
    </details>;
  }
  if (payload.kind === 'replenishment') return <p>{payload.replenishment.quantity} {payload.replenishment.resourceId} for {name(payload.replenishment.entityId)}</p>;
  if (payload.kind === 'organization') return <p>{name(payload.organization.recordId)} · operational parent {payload.organization.operationalId
    ? name(payload.organization.operationalId) : 'none'}</p>;
  return <p>{payload.cancellation.target} · {payload.cancellation.reason}</p>;
}

// ---------------------------------------------------------------------------------------------------------------

type Effect = { type: 'record'; recordId: string; field: string; value: string } | { type: 'inventory'; entityId: string; resourceId: string; quantity: string }
  | { type: 'airfield'; installationId: string; condition: string } | { type: 'infrastructure'; featureId: string; condition: string };
const recordFields = ['status', 'readiness', 'morale', 'fatigue', 'damage', 'condition', 'personnelPresent', 'casualties', 'crewPresent',
  'presentAircraft', 'operationalAircraft', 'damagedAircraft'] as const;

export function AdjudicationPanel({ snapshot, accept }: { snapshot: SharedSnapshot; accept: (change: SharedChange) => void }) {
  const { scenario: s, play } = snapshot;
  const { run, error, busy } = useRun(snapshot, accept);
  const [kind, setKind] = useState<typeof adjudicationKinds[number]>(adjudicationKinds[0]);
  const [title, setTitle] = useState('');
  const [outcome, setOutcome] = useState('');
  const [submissionId, setSubmission] = useState('');
  const [effects, setEffects] = useState<Effect[]>([]);
  const [disclosures, setDisclosures] = useState<{ audience: Audience; title: string; description: string }[]>([]);
  const factions = s.military.records.filter((item) => item.kind === 'faction');
  const members = play.members.filter((item) => item.role === 'player' || item.role === 'observer');
  const names = useMemo(() => new Map(play.members.map((item) => [item.id, item.name])), [play.members]);
  const byId = useMemo(() => new Map(s.military.records.map((item) => [item.id, item])), [s.military.records]);
  const entities = s.military.records.filter((item) => 'position' in item);
  const installations = s.military.records.filter((item) => item.kind === 'installation');
  const update = (index: number, patch: Partial<Effect>) => setEffects(effects.map((item, other) => other === index ? { ...item, ...patch } as Effect : item));
  function build() {
    return effects.map((effect) => {
      if (effect.type === 'record') {
        const record = byId.get(effect.recordId) as MilitaryRecord;
        const numeric = effect.field !== 'status' && effect.field !== 'condition';
        return { type: 'record', recordId: effect.recordId, expected: record.revision, patch: { [effect.field]: numeric ? Number(effect.value) : effect.value } };
      }
      if (effect.type === 'inventory') return { type: 'inventory', entityId: effect.entityId, resourceId: effect.resourceId, quantity: Number(effect.quantity),
        expected: byId.get(effect.entityId)!.revision };
      if (effect.type === 'airfield') return { type: 'airfield', installationId: effect.installationId, condition: effect.condition };
      return { type: 'infrastructure', featureId: effect.featureId, condition: effect.condition };
    });
  }
  return <section aria-label="Manual adjudication">
    <h2>Adjudication</h2>
    <p className="hint">Umpires decide outcomes. Effects are validated and applied; each audience receives only its own disclosure.</p>
    <form className="shared-form" aria-label="Adjudication form" onSubmit={(event) => {
      event.preventDefault();
      const recordIds = [...new Set(effects.flatMap((item) => item.type === 'record' ? [item.recordId] : item.type === 'inventory' ? [item.entityId]
        : item.type === 'airfield' ? [item.installationId] : []))];
      void run({ kind: 'adjudication.record', adjudication: { kind, title, outcome, recordIds, effects: build(),
        disclosures: disclosures.map((item) => ({ audience: [item.audience], title: item.title, description: item.description, recordIds: [] })),
        submissionId: submissionId || undefined } }).then((change) => {
        if (change) { setTitle(''); setOutcome(''); setEffects([]); setDisclosures([]); setSubmission(''); }
      });
    }}>
      <label>Adjudication type<select value={kind} onChange={(event) => setKind(event.target.value as typeof kind)}>{adjudicationKinds.map((item) => <option key={item}>{item}</option>)}</select></label>
      <label>Title<input value={title} onChange={(event) => setTitle(event.target.value)} required /></label>
      <label>Authoritative outcome (umpires only)<textarea value={outcome} onChange={(event) => setOutcome(event.target.value)} required /></label>
      <label>Related order<select value={submissionId} onChange={(event) => setSubmission(event.target.value)}>
        <option value="">None</option>{play.submissions.map((item) => <option key={item.id} value={item.id}>{item.playerName} · {payloadSummary(s, item.revisions.at(-1)!.payload)}</option>)}</select></label>
      <fieldset><legend>Effects</legend>
        {effects.map((effect, index) => <div key={index} className="play-row" aria-label={'Effect ' + (index + 1)}>
          {effect.type === 'record' && <>
            <label>Record<select value={effect.recordId} onChange={(event) => update(index, { recordId: event.target.value })}>
              <option value="">Choose</option>{entities.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
            <label>Field<select value={effect.field} onChange={(event) => update(index, { field: event.target.value })}>{recordFields.map((item) => <option key={item}>{item}</option>)}</select></label>
            {effect.field === 'status' ? <label>Value<select value={effect.value} onChange={(event) => update(index, { value: event.target.value })}>
              <option value="">Choose</option>{statuses.map((item) => <option key={item}>{item}</option>)}</select></label>
              : <label>Value<input value={effect.value} onChange={(event) => update(index, { value: event.target.value })} /></label>}
          </>}
          {effect.type === 'inventory' && <>
            <label>Unit or installation<select value={effect.entityId} onChange={(event) => update(index, { entityId: event.target.value })}>
              <option value="">Choose</option>{entities.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
            <label>Resource ID<input value={effect.resourceId} onChange={(event) => update(index, { resourceId: event.target.value })} /></label>
            <label>New quantity<input type="number" min={0} step="any" value={effect.quantity} onChange={(event) => update(index, { quantity: event.target.value })} /></label>
          </>}
          {effect.type === 'airfield' && <>
            <label>Airfield<select value={effect.installationId} onChange={(event) => update(index, { installationId: event.target.value })}>
              <option value="">Choose</option>{installations.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
            <label>Condition<select value={effect.condition} onChange={(event) => update(index, { condition: event.target.value })}>{airfieldConditions.map((item) => <option key={item}>{item}</option>)}</select></label>
          </>}
          {effect.type === 'infrastructure' && <>
            <label>Feature<select value={effect.featureId} onChange={(event) => update(index, { featureId: event.target.value })}>
              <option value="">Choose</option>{s.features.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
            <label>Condition<select value={effect.condition} onChange={(event) => update(index, { condition: event.target.value })}>{infrastructureConditions.map((item) => <option key={item}>{item}</option>)}</select></label>
          </>}
          <button type="button" onClick={() => setEffects(effects.filter((_, other) => other !== index))}>Remove effect</button>
        </div>)}
        <div className="actions">
          <button type="button" onClick={() => setEffects([...effects, { type: 'record', recordId: '', field: 'readiness', value: '' }])}>Add unit effect</button>
          <button type="button" onClick={() => setEffects([...effects, { type: 'inventory', entityId: '', resourceId: 'general-supplies', quantity: '0' }])}>Add inventory effect</button>
          <button type="button" onClick={() => setEffects([...effects, { type: 'airfield', installationId: '', condition: airfieldConditions[0] }])}>Add airfield effect</button>
          <button type="button" onClick={() => setEffects([...effects, { type: 'infrastructure', featureId: '', condition: infrastructureConditions[0] }])}>Add infrastructure effect</button>
        </div>
      </fieldset>
      <fieldset><legend>Disclosures</legend>
        {disclosures.map((item, index) => <div key={index} className="play-card" aria-label={'Disclosure ' + (index + 1)}>
          <AudiencePicker s={s} value={item.audience} members={members} change={(audience) => setDisclosures(disclosures.map((entry, other) => other === index ? { ...entry, audience } : entry))} />
          <label>Report title<input value={item.title} onChange={(event) => setDisclosures(disclosures.map((entry, other) => other === index ? { ...entry, title: event.target.value } : entry))} /></label>
          <label>What this audience learns<textarea value={item.description} onChange={(event) => setDisclosures(disclosures.map((entry, other) => other === index ? { ...entry, description: event.target.value } : entry))} /></label>
          <button type="button" onClick={() => setDisclosures(disclosures.filter((_, other) => other !== index))}>Remove disclosure</button>
        </div>)}
        <button type="button" onClick={() => setDisclosures([...disclosures, { audience: { type: 'faction', id: factions[0]?.id ?? '' }, title: title, description: '' }])}>Add disclosure</button>
      </fieldset>
      <button className="primary" disabled={busy}>Record adjudication</button>
    </form>
    {error && <p role="alert" className="error">{error}</p>}
    <h3>Recorded adjudications</h3>
    {[...play.adjudications].reverse().map((item) => <article key={item.id} className="play-card" aria-label="Recorded adjudication">
      <strong>{item.title}</strong><small>{item.kind} · {item.by.name} · {clock(item.campaignAt)}</small>
      <p>{item.outcome}</p>
      <small>{item.effects.length} effects · disclosed to {item.disclosures.map((entry) => entry.audience.map((audience) => audienceLabel(s, audience, names)).join(', ')).join('; ') || 'nobody'}</small>
    </article>)}
  </section>;
}
