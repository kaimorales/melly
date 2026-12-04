import { useEffect, useRef, useState } from 'react';
import { backend } from './backend';
import { wikiEditionName, wikiSize, type WikiCatalogEntry, type WikiPack, type WikiProgress } from './wiki-types';

const collection = 'wikipedia_en_all';
export const isEnglishWikipedia = (entry: WikiCatalogEntry) => entry.collection === collection && entry.language === 'eng';
let lastEditions: WikiCatalogEntry[] = [];

export function EnglishWikipedia({pageEntries, resume, packs, active, onDownload, onBrowse}: {
  pageEntries?: WikiCatalogEntry[];
  resume?: WikiCatalogEntry;
  packs: WikiPack[];
  active: WikiProgress[];
  onDownload(id: string): void;
  onBrowse(id: string, edition: WikiCatalogEntry): void;
}) {
  const previous = resume && isEnglishWikipedia(resume) ? resume : undefined;
  const [editions, setEditions] = useState(lastEditions);
  const [selectedId, setSelectedId] = useState(previous?.id);
  const [loading, setLoading] = useState(!lastEditions.length);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const action = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (previous && lastEditions.length && !retry) return;
    let live = true;
    setError('');
    setLoading(true);
    backend.invoke<WikiCatalogEntry[]>('wiki_catalog_editions', {collection, language:'eng'}).then(items => {
      if (!live) return;
      const options = items.filter(isEnglishWikipedia).sort((a,b) => (a.bytes || Infinity) - (b.bytes || Infinity));
      lastEditions = options;
      setEditions(options);
      setLoading(false);
    }).catch(reason => { if (live) { setError(String(reason)); setLoading(false); } });
    return () => { live = false; };
  }, [previous, retry]);
  const fallback = !loading && pageEntries ? pageEntries.filter(isEnglishWikipedia) : [];
  const available = editions.length ? editions : fallback;
  const options = previous && !available.some(item => item.id === previous.id) ? [...available, previous] : available;
  const selected = options.find(item => item.id === selectedId)
    || options.find(item => active.some(job => job.id === item.id))
    || options.find(item => packs.some(pack => pack.id === item.id))
    || options.find(item => item.edition === 'nopic') || options[0];
  const installed = packs.some(pack => pack.id === selected?.id);
  const job = active.find(item => item.id === selected?.id);
  useEffect(() => { if (previous && selected?.id === previous.id && installed) action.current?.focus(); }, [previous, selected?.id, installed]);
  let downloadLabel = selected?.bytes ? 'Download ' + wikiSize(selected.bytes) : 'Download edition';
  if (job) downloadLabel = job.phase === 'paused' ? 'Resume download' : 'In progress';

  return <section className="wiki-featured" aria-label="English Wikipedia">
    <header><h3>English Wikipedia</h3><p>Choose an edition to read offline.</p></header>
    {!!options.length && <fieldset className="wiki-featured-options"><legend className="sr-only">Choose an edition</legend>
      {options.map(item => <label className="wiki-format-option" key={item.id}>
        <input type="radio" name="english-wikipedia-edition" checked={item.id === selected?.id}
          aria-describedby={item.edition === 'nopic' ? 'wiki-images-' + item.id : undefined}
          aria-label={wikiEditionName(item.edition) + ' · ' + wikiSize(item.bytes)} onChange={() => setSelectedId(item.id)} />
        <span><strong>{wikiEditionName(item.edition)}</strong><small>{wikiSize(item.bytes)}
          {item.edition === 'nopic' && <> · <span id={'wiki-images-' + item.id}>No images</span></>}</small></span>
      </label>)}
    </fieldset>}
    {selected && <div className="wiki-featured-actions">
      {installed ? <button ref={action} className="button primary" onClick={() => onBrowse(selected.id, selected)}>Browse</button>
        : <button ref={action} className="button primary" disabled={!!job && job.phase !== 'paused'} onClick={() => onDownload(selected.id)}>
          {downloadLabel}
        </button>}
    </div>}
    {!selected && loading && <p className="wiki-muted" role="status">Looking up editions…</p>}
    {error && <p className="wiki-error" role="alert">{error} <button className="button" onClick={() => setRetry(n => n + 1)}>Retry English editions</button></p>}
    {!selected && !loading && !error && <p className="wiki-muted">English Wikipedia editions are currently unavailable.</p>}
  </section>;
}
