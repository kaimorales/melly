import { useEffect, useRef, useState } from 'react';
import { backend } from './backend';
import { wikiLanguageLabel } from './WikiLanguageFilter';
import { wikiSize, type WikiCatalogEntry, type WikiPack, type WikiProgress } from './wiki-types';

const editionNames: Record<string, string> = {mini:'Article introductions', nopic:'Full articles', maxi:'Full articles and images'};
const editionText = (item: WikiCatalogEntry) => (editionNames[item.edition] || item.edition || 'Standard') + ' · ' + wikiSize(item.bytes);

export function CatalogCollection({editions, packs, active, resume, onDownload, onBrowse}: {
  editions: WikiCatalogEntry[];
  packs: WikiPack[];
  active: WikiProgress[];
  resume?: WikiCatalogEntry;
  onDownload(id: string): void;
  onBrowse(id: string, edition: WikiCatalogEntry): void;
}) {
  const first = editions[0];
  const previous = resume && (resume.collection || resume.title) === (first.collection || first.title) && resume.language === first.language ? resume : undefined;
  const [chosen, setChosen] = useState<WikiCatalogEntry | undefined>(previous);
  const [expanded, setExpanded] = useState(false);
  const [family, setFamily] = useState<WikiCatalogEntry[] | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const entry = chosen || first;
  const wholeLanguage = /^wikipedia_[^_]+_all$/.test(entry.collection);
  const title = wholeLanguage && entry.title === 'Wikipedia' ? 'Wikipedia · ' + wikiLanguageLabel(entry.language) : entry.title;
  const installed = packs.some(item => item.id === entry.id);
  const job = active.find(item => item.id === entry.id);
  const action = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (previous) action.current?.focus(); }, [previous]);
  useEffect(() => {
    if (!expanded || family || !first.collection) return;
    let live = true;
    setError('');
    backend.invoke<WikiCatalogEntry[]>('wiki_catalog_editions', {collection:first.collection, language:first.language}).then(items => {
      if (!live) return;
      const unique = new Map(editions.map(item => [item.id, item]));
      for (const item of items) unique.set(item.id, item);
      setFamily([...unique.values()].sort((a,b) => (a.bytes || Infinity) - (b.bytes || Infinity)));
    }).catch(reason => { if (live) setError(String(reason)); });
    return () => { live = false; };
  }, [expanded, first.collection, first.language, editions, family, retry]);

  return <div className="wiki-pack-row wiki-collection">
    <div><strong>{title}</strong>{wholeLanguage ? <p>Complete language collection</p> : entry.description && <p>{entry.description}</p>}
      <small>{[wikiLanguageLabel(entry.language), entry.articleCount != null && entry.articleCount.toLocaleString() + ' articles', entry.date].filter(Boolean).join(' · ')}</small>
      <details className="wiki-edition" onToggle={e => setExpanded(e.currentTarget.open)}>
        <summary aria-label={'Editions of ' + title}>Editions <span>{editionText(entry)}</span></summary>
        {expanded && <div className="wiki-edition-options" role="group" aria-label={'Editions of ' + title}>
          {(family || editions).map(item => <label key={item.id}>
            <input type="radio" name={'edition-' + first.id} checked={entry.id === item.id} onChange={() => setChosen(item)} />{editionText(item)}
          </label>)}
          {first.collection && !family && !error && <small role="status">Checking available editions…</small>}
          {error && <p role="alert" className="wiki-error">{error} <button className="text-action" onClick={() => setRetry(n => n + 1)}>Retry editions</button></p>}
        </div>}
      </details>
      {entry.pictures === false && <small>No pictures</small>}
      {entry.pictures === true && entry.edition !== 'maxi' && <small>Includes pictures</small>}
    </div>
    {installed ? <button ref={action} className="button" onClick={() => onBrowse(entry.id,entry)}>Browse</button>
      : <button ref={action} className="button" disabled={!!job} onClick={() => onDownload(entry.id)}>
        {job ? job.phase === 'paused' ? 'Paused' : 'In progress' : 'Download'}</button>}
  </div>;
}
