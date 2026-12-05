import React, { useEffect, useState } from 'react';
import type { CampaignSummary, CampaignVisibility } from '../../../../packages/shared-campaign/protocol.js';
import { message } from '../forms.js';
import { SharedError, sharedAPI, type Session } from './client.js';
import { SharedWorkspace } from './workspace.js';

export function sharedMode() {
  return location.protocol !== 'file:' && new URLSearchParams(location.search).get('mode') === 'shared';
}

export function setSharedLocation(enabled: boolean, id?: string) {
  const url = new URL(location.href);
  if (enabled) url.searchParams.set('mode', 'shared');
  else url.searchParams.delete('mode');
  if (enabled && id) url.searchParams.set('campaign', id);
  else url.searchParams.delete('campaign');
  history.replaceState(null, '', url);
}

export function SharedApp({ local }: { local: () => void }) {
  const [account, setAccount] = useState<Session | null>();
  const [attempt, reload] = useState(0);
  const [id, setId] = useState(() => new URLSearchParams(location.search).get('campaign') ?? '');
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setError('');
    sharedAPI.session(signal).then((session) => {
      if (!signal.aborted) setAccount(session);
    }, (failure: unknown) => {
      if (signal.aborted) return;
      setAccount(null);
      if (!(failure instanceof SharedError && failure.status === 401)) setError(message(failure));
    });
    return () => controller.abort();
  }, [attempt]);
  function open(campaign = '') {
    setId(campaign);
    setSharedLocation(true, campaign);
  }
  async function logout() {
    setError('');
    try { await sharedAPI.logout(); setAccount(null); }
    catch (failure) { setError(message(failure)); }
  }
  return <main className="shared-app">
    <header>
      <div className="brand"><strong>Pacific Atlas</strong></div>
      <span className="divider" />
      <strong>Shared campaigns</strong>
      <span className="flex" />
      {account && <><span>{account.name}</span><button type="button" onClick={() => void logout()}>Sign out</button></>}
      <button type="button" className="outlined" onClick={local}>Local editor</button>
    </header>
    {account ? id ? <SharedWorkspace key={id} id={id} showLobby={() => open()} /> : <CampaignLobby session={account} open={open} />
      : <section className="shared-lobby">
        {account === undefined && !error ? <p role="status">Checking your session…</p> : <>
          <h1>Shared campaigns</h1>
          {error ? <button type="button" onClick={() => { setAccount(undefined); reload((old) => old + 1); }}>Retry connection</button>
            : <a className="shared-signin" href={sharedAPI.login()}>Sign in with Discord</a>}
        </>}
      </section>}
    {error && <p role="alert" className="alert">{error}</p>}
  </main>;
}

const visibilityLabels: Record<CampaignVisibility, string> = { 'administrator-only': 'Administrator-only', restricted: 'Restricted player views',
  'unrestricted-testing': 'Unrestricted testing' };
const roleLabels: Record<CampaignSummary['role'], string> = { owner: 'Owner', admin: 'Administrator', player: 'Player', observer: 'Observer' };

function CampaignLobby({ session, open }: { session: Session; open: (id: string) => void }) {
  const [campaigns, setCampaigns] = useState<CampaignSummary[]>();
  const [visibility, setVisibility] = useState<CampaignVisibility>('administrator-only');
  const [file, setFile] = useState<File>();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    sharedAPI.list(controller.signal).then((value) => {
      if (!controller.signal.aborted) setCampaigns(value.campaigns);
    }, (failure: unknown) => {
      if (!controller.signal.aborted) setError(message(failure));
    });
    return () => controller.abort();
  }, []);
  async function create(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError('');
    try {
      const input = file ? { scenario: JSON.parse(await file.text()) } : { name: name.trim() };
      open((await sharedAPI.create(input, visibility)).id);
    } catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }
  return <section className="shared-lobby">
    <h1>Campaigns</h1>
    <p>Your Atlas account ID <code>{session.id}</code></p>
    <div className="shared-campaigns">
      {campaigns ? campaigns.map((campaign) => <button type="button" className="savedrow" key={campaign.id} onClick={() => open(campaign.id)}>
        <strong>{campaign.name}</strong>
        <small>{visibilityLabels[campaign.visibility]} · {roleLabels[campaign.role]}</small>
      </button>) : !error && <p role="status">Loading campaigns…</p>}
      {campaigns?.length === 0 && <p>No shared campaigns yet.</p>}
    </div>
    <form className="shared-form" onSubmit={create}>
      <h2>Create or import a campaign</h2>
      <label>Portable scenario file<input type="file" accept=".json,application/json" onChange={(event) => setFile(event.target.files?.[0])} /></label>
      {!file && <label>Campaign name<input required value={name} onChange={(event) => setName(event.target.value)} /></label>}
      <label>Campaign visibility<select value={visibility} onChange={(event) => setVisibility(event.target.value as CampaignVisibility)}>
        <option value="administrator-only">Administrator-only</option>
        <option value="restricted">Restricted player views</option>
        <option value="unrestricted-testing">Unrestricted testing</option>
      </select></label>
      {visibility === 'restricted' && <p>Players and observers receive only what their permissions and visibility rules allow, filtered on the server.</p>}
      {visibility === 'unrestricted-testing' && <p>Authorized test members can view all campaign records.</p>}
      <button className="primary" disabled={busy || (!file && !name.trim())}>{file ? 'Import shared campaign' : 'Create shared campaign'}</button>
    </form>
    {error && <p role="alert" className="error">{error}</p>}
  </section>;
}
