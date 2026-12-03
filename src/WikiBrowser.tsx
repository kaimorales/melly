import { useEffect, useId, useState } from 'react';
import { backend } from './backend';
import { Icon } from './icons';
import { type WikiHit, type WikiPack } from './wiki-types';
import './wiki.css';

export function WikiBrowser({ onOpen, onManage, initialPackId = '' }: {
  onOpen: (hit: WikiHit) => void;
  onManage?: () => void;
  initialPackId?: string;
}) {
  const inputId = useId();
  const [packs, setPacks] = useState<WikiPack[]>([]);
  const [pack, setPack] = useState(initialPackId);
  const [ready, setReady] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<WikiHit[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    backend.invoke<WikiPack[]>('wiki_packs').then(items => {
      if (active) { setPacks(items); setReady(true); }
    }).catch(reason => { if (active) { setError(String(reason)); setBusy(false); } });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!ready || !packs.length) return;
    let current = true;
    setResults([]); setBusy(true); setError('');
    const timer = window.setTimeout(() => {
      backend.invoke<WikiHit[]>('wiki_search', { query, packId: pack || null, limit: 20 }).then(items => {
        if (current) { setResults(items); setBusy(false); }
      }).catch(reason => { if (current) { setError(String(reason)); setBusy(false); } });
    }, query ? 180 : 0);
    return () => { current = false; window.clearTimeout(timer); };
  }, [ready, packs, query, pack]);
  return <section className="wiki-browser" aria-label="Offline Wikipedia">
    <div className="wiki-section-head"><h3>Offline Wikipedia</h3>{onManage && <button className="text-action" onClick={onManage}>Manage packs</button>}</div>
    {error && <p className="wiki-error" role="alert">{error}</p>}
    {ready && !packs.length ? <div className="wiki-empty"><p>Download a Wikipedia pack or import a .zim archive to read and search on this Mac.</p>
      {onManage && <button className="button" onClick={onManage}>Get a pack</button>}</div> : <>
      {!!packs.length && <><div className="wiki-search-field"><Icon name="search" /><input id={inputId} aria-label="Search offline articles" type="search" maxLength={256}
        value={query} placeholder="Search offline articles…" onChange={event => setQuery(event.target.value)} /></div>
        <label className="wiki-scope">Search in <select value={pack} onChange={event => setPack(event.target.value)}>
          <option value="">All installed packs</option>{packs.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
        </select></label>
        {packs.some(p => (!pack || pack === p.id) && !p.searchReady) && <small className="wiki-muted">Article titles are available. Full-text results grow as indexing finishes.</small>}</>}
      <div aria-busy={busy} className="wiki-results">
        {busy && !error && <p className="wiki-muted" role="status">Searching on this Mac…</p>}
        {!busy && !error && !results.length && <p className="wiki-muted">No matching articles.</p>}
        {results.map(hit => <button type="button" key={hit.packId + ':' + hit.path} className="wiki-result" onClick={() => onOpen(hit)}>
          <strong>{hit.title}</strong><span>{hit.snippet}</span>
          {packs.length > 1 && <small>{packs.find(item => item.id === hit.packId)?.title}</small>}
        </button>)}
      </div>
    </>}
  </section>;
}
