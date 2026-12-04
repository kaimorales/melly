import { useEffect, useState } from 'react';
import { backend } from './backend';
import { Icon } from './icons';
import { type WikiHit, type WikiPack } from './wiki-types';
import './wiki.css';

interface Cursor {title: string; row: number}
interface Titles {items: WikiHit[]; next: Cursor | null}

export function WikiBrowser({ onOpen, onManage, initialPackId = '', initialQuery = '', onChange }: {
  onOpen: (hit: WikiHit) => void;
  onManage?: () => void;
  initialPackId?: string;
  initialQuery?: string;
  onChange?: (packId: string, query: string) => void;
}) {
  const [packs, setPacks] = useState<WikiPack[] | null>(null);
  const [pack, setPack] = useState(initialPackId);
  const [query, setQuery] = useState(initialQuery);
  const [cursors, setCursors] = useState<(Cursor | null)[]>([null]);
  const [results, setResults] = useState<Titles | null>(null);
  const [error, setError] = useState('');
  const selected = packs?.find(item => item.id === pack);
  const after = cursors[cursors.length - 1];
  function change(packId: string, term: string) {
    setPack(packId); setQuery(term); setCursors([null]); onChange?.(packId,term);
  }
  useEffect(() => {
    let active = true;
    backend.invoke<WikiPack[]>('wiki_packs').then(items => {
      if (active) setPacks(items);
    }).catch(reason => { if (active) setError(String(reason)); });
    return () => { active = false; };
  }, []);
  const term = query.trim();
  useEffect(() => {
    if (!packs?.length) return;
    let current = true;
    setResults(null); setError('');
    if (!term && !pack) return;
    const timer = window.setTimeout(() => {
      const request = term
        ? backend.invoke<WikiHit[]>('wiki_search', {query:term, packId:pack || null, limit:32}).then(items => ({items,next:null}))
        : backend.invoke<Titles>('wiki_browse', {packId:pack, after});
      request.then(value => { if (current) setResults(value); }).catch(reason => { if (current) setError(String(reason)); });
    }, term ? 120 : 0);
    return () => { current = false; window.clearTimeout(timer); };
  }, [packs, term, pack, after]);
  return <section className="wiki-browser" aria-label="Offline Wikipedia">
    <div className="wiki-section-head"><h3>{selected?.title || 'Offline Wikipedia'}</h3>{onManage && !!packs?.length && <button className="button" onClick={onManage}><Icon name="plus" />Download more packs</button>}</div>
    {error && <p className="wiki-error" role="alert">{error}</p>}
    {packs?.length === 0 && <div className="wiki-empty"><p>Download a Wikipedia pack or import a .zim archive to read and search on this Mac.</p>
      {onManage && <button className="button primary" onClick={onManage}>Download Wikipedia packs</button>}</div>}
    {!!packs?.length && <>
      <div className="wiki-search-field"><Icon name="search" /><input aria-label="Search offline articles" type="search" maxLength={256}
        value={query} placeholder="Search offline articles…" onChange={event => change(pack, event.target.value)} /></div>
      <label className="wiki-scope">Search in <select value={pack} onChange={event => change(event.target.value,query)}>
        <option value="">All installed packs</option>{packs.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
      </select></label>
      {packs.some(p => (!pack || pack === p.id) && !p.searchReady) && <small className="wiki-muted">Article titles are available. Full-text results grow as indexing finishes.</small>}
      {!pack && !term ? <div className="wiki-results">{packs.map(item => <button type="button" className="wiki-result" key={item.id} onClick={() => change(item.id,'')}>
        <span className="wiki-result-body"><strong>{item.title}</strong><small>{item.articles.toLocaleString()} articles</small></span>
        <Icon name="chevron" /></button>)}</div> :
        <div aria-busy={!results && !error} className="wiki-results">
          {!results && !error && <p className="wiki-muted" role="status">{term ? 'Searching on this Mac…' : 'Loading titles…'}</p>}
          {results && !results.items.length && <p className="wiki-muted">No matching articles.</p>}
          {results?.items.map(hit => <button type="button" key={hit.packId + ':' + hit.path} className="wiki-result" onClick={() => onOpen(hit)}>
            <span className="wiki-result-body"><strong>{hit.title}</strong>{hit.snippet && <span>{hit.snippet}</span>}
              {!pack && packs.length > 1 && <small>{packs.find(item => item.id === hit.packId)?.title}</small>}
            </span><Icon name="chevron" />
          </button>)}
          {!term && (cursors.length > 1 || results?.next) && <div className="wiki-packs-actions">
            {cursors.length > 1 && <button className="button" onClick={() => setCursors(cursors.slice(0,-1))}>Previous titles</button>}
            {results?.next && <button className="button" onClick={() => setCursors([...cursors, results.next])}>Next titles</button>}
          </div>}
        </div>}
    </>}
  </section>;
}
