import { useEffect, useMemo, useRef, useState } from 'react';
import { backend } from './backend';
import { Icon } from './icons';
import { wikiSize, type WikiCatalogEntry, type WikiCatalogPage, type WikiPack, type WikiProgress } from './wiki-types';

const editionNames: Record<string, string> = {mini: 'Introductions', nopic: 'Full text', maxi: 'Full text and images'};
const languages = new Intl.DisplayNames(undefined, {type:'language'});

function CatalogCollection({editions, packs, active, onDownload}: {
  editions: WikiCatalogEntry[]; packs: WikiPack[]; active: WikiProgress[]; onDownload(id: string): void;
}) {
  const [chosen, setChosen] = useState('');
  const entry = editions.find(item => item.id === chosen) || editions[0];
  const installed = packs.some(item => item.id === entry.id);
  const pending = active.some(item => item.id === entry.id);
  const language = /^[a-z]{2,3}$/.test(entry.language) ? languages.of(entry.language) : entry.language;
  return <div className="wiki-pack-row wiki-collection">
    <div><strong>{entry.title}</strong>{entry.description && <p>{entry.description}</p>}
      <small>{[language, entry.articleCount != null && entry.articleCount.toLocaleString() + ' articles', entry.date].filter(Boolean).join(' · ')}</small>
      <div className="wiki-edition">{editions.length > 1
        ? <select aria-label={'Edition of ' + entry.title} value={entry.id} onChange={event => setChosen(event.target.value)}>
            {editions.map(item => <option key={item.id} value={item.id}>{editionNames[item.edition] || item.edition || 'Standard'} · {wikiSize(item.bytes)}</option>)}</select>
        : <span>{[editionNames[entry.edition] || entry.edition, wikiSize(entry.bytes)].filter(Boolean).join(' · ')}</span>}
        {entry.pictures === false && <small>No pictures</small>}
        {entry.pictures === true && entry.edition !== 'maxi' && <small>Includes pictures</small>}
      </div>
    </div>
    <button className="button" disabled={installed || pending} onClick={() => onDownload(entry.id)}>
      {installed ? 'Installed' : pending ? 'In progress' : 'Download'}</button>
  </div>;
}

export function WikiCatalog({initialQuery, packs, active, onDownload}: {
  initialQuery: string; packs: WikiPack[]; active: WikiProgress[]; onDownload(id: string): void;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [request, setRequest] = useState({query: initialQuery, language: 'eng', start: 0});
  const [entries, setEntries] = useState<WikiCatalogEntry[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    let live = true;
    setBusy(true); setError('');
    if (!request.start) { setEntries([]); setNext(null); }
    backend.invoke<WikiCatalogPage>('wiki_catalog', request).then(page => {
      if (!live) return;
      setEntries(previous => request.start ? [...previous, ...page.entries] : page.entries);
      setNext(page.next);
    }).catch(reason => { if (live) setError(String(reason)); }).finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [request]);
  const groups = useMemo(() => {
    const collections = new Map<string, Map<string, WikiCatalogEntry>>();
    for (const entry of entries) {
      const key = JSON.stringify([entry.collection || entry.title, entry.language]);
      const editions = collections.get(key) || new Map();
      editions.set(entry.id, entry);
      collections.set(key, editions);
    }
    const groups = [...collections].map(([key, items]) => ({
      key, editions: [...items.values()].sort((a, b) => (a.bytes || Infinity) - (b.bytes || Infinity)),
    }));
    if (!request.query) groups.sort((a, b) => a.editions[0].title.localeCompare(b.editions[0].title));
    return groups;
  }, [entries, request.query]);
  return <section aria-label="Wikipedia pack catalog">
    <form className="wiki-catalog-query" onSubmit={event => {
      event.preventDefault(); setRequest({...request, query: query.trim(), start: 0});
    }}>
      <Icon name="search" /><input ref={input} aria-label="Find a Wikipedia pack" type="search" placeholder="Search by subject or collection…" maxLength={128} value={query} onChange={event => setQuery(event.target.value)} />
      <button className="button" type="submit">Search</button>
    </form>
    <label className="wiki-scope">Language <select value={request.language} onChange={event => setRequest({query: query.trim(), start: 0, language: event.target.value})}>
      <option value="eng">English</option><option value="">All languages</option>
    </select></label>
    <div className="wiki-catalog-list" aria-busy={busy}>
      {groups.map(group => <CatalogCollection key={group.key} editions={group.editions} active={active} packs={packs} onDownload={onDownload} />)}
      {!groups.length && !busy && !error && <div>
        <p className="wiki-muted">No matching packs. Try a broader subject or search all languages.</p>
        {request.query && <button className="text-action" onClick={() => {
          setQuery(''); setRequest({query:'', language:request.language, start:0});
        }}>Browse all collections</button>}
      </div>}
      {busy && <p className="wiki-muted" role="status">Searching Kiwix…</p>}
      {error && <p className="wiki-error" role="alert">{error} <button className="text-action" onClick={() => setRequest({...request})}>Retry</button></p>}
      {next !== null && !busy && !error && <button className="text-action" onClick={() => setRequest({...request, start:next})}>More collections</button>}
    </div>
  </section>;
}
