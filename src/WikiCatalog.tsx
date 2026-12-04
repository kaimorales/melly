import { useEffect, useMemo, useRef, useState } from 'react';
import { backend } from './backend';
import { Icon } from './icons';
import { WikiLanguageFilter, wikiLanguageLabel } from './WikiLanguageFilter';
import { WikiSubjectCatalog } from './WikiSubjectCatalog';
import { CatalogCollection } from './WikiCatalogCollection';
import type { WikiCatalogEntry, WikiCatalogPage, WikiPack, WikiPackLocation, WikiProgress } from './wiki-types';

interface CatalogProps {
  location: WikiPackLocation;
  onChange(next: WikiPackLocation): void;
  packs: WikiPack[];
  active: WikiProgress[];
  onDownload(id: string): void;
  onBrowse(id: string, edition?: WikiCatalogEntry): void;
}

// The in-memory page keeps a return from reading intact when the Mac goes offline.
let lastPage: {key: string; page: WikiCatalogPage} | null = null;

export function WikiCatalog(props: CatalogProps) {
  const {location, onChange} = props;
  const language = location.language ?? 'eng';
  const english = language === 'eng';
  const applied = location.query || '';
  const [query, setQuery] = useState(applied);
  const input = useRef<HTMLInputElement>(null);
  const focusSearchOnEntry = useRef(!location.resumeId);
  useEffect(() => { if (focusSearchOnEntry.current) input.current?.focus({preventScroll: true}); }, []);

  function search(text: string, code: string, complete = false) {
    setQuery(text);
    onChange({query: text, language: code, complete});
  }
  function chooseLanguage(code: string) {
    const term = query.trim().toLocaleLowerCase();
    const isLanguageQuery = code && [code, wikiLanguageLabel(code).toLocaleLowerCase(), Intl.getCanonicalLocales(code)[0]].includes(term);
    search(isLanguageQuery ? '' : query, code, code !== 'eng' && !!location.complete);
  }
  return <section aria-label="Wikipedia pack catalog">
    <form className="wiki-catalog-query" onSubmit={event => {
      event.preventDefault();
      search(query.trim(), language, !!location.complete);
    }}>
      <Icon name="search" />
      <input ref={input} aria-label="Find a Wikipedia pack" type="search" placeholder={english ? 'Search a subject, like physics or computing' : 'Search by subject or collection'}
        maxLength={128} value={query} onChange={event => {
          if (english) search(event.target.value, language);
          else setQuery(event.target.value);
        }} />
      <button className="button" type="submit">Search</button>
    </form>
    <div className="wiki-catalog-filters"><div className="wiki-catalog-controls">
      <WikiLanguageFilter value={language} onChange={chooseLanguage} />
      {!english && <label className="wiki-complete"><input type="checkbox" checked={!!location.complete}
        onChange={event => search(query.trim(), language, event.target.checked)}/>Full Wikipedias only</label>}
    </div></div>
    {english ? <WikiSubjectCatalog query={applied.trim()} resume={location.resumeEdition} packs={props.packs} active={props.active}
      onDownload={props.onDownload} onBrowse={props.onBrowse} onClear={() => { search('', language); input.current?.focus(); }} />
      : <WorldCatalog {...props} language={language} onClear={() => search('', language)} onPage={offsets => {
        onChange({query: applied, language, complete: !!location.complete, offsets});
        input.current?.scrollIntoView({block: 'nearest'});
        input.current?.focus({preventScroll: true});
      }}/>}
  </section>;
}

function WorldCatalog({location, language, packs, active, onDownload, onBrowse, onClear, onPage}: CatalogProps & {
  language: string;
  onClear(): void;
  onPage(offsets: number[]): void;
}) {
  const applied = location.query || '';
  const complete = !!location.complete;
  const offsets = location.offsets;
  const start = offsets?.at(-1) || 0;
  const key = JSON.stringify([applied, language, complete, start]);
  const [loaded, setLoaded] = useState<typeof lastPage>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let live = true;
    setError('');
    if (location.resumeId && lastPage?.key === key && retry === 0) {
      setLoaded(lastPage);
      return;
    }
    backend.invoke<WikiCatalogPage>('wiki_catalog', {query: applied, language, complete, start}).then(page => {
      if (live) { lastPage = {key, page}; setLoaded(lastPage); }
    }).catch(reason => { if (live) setError(String(reason)); });
    return () => { live = false; };
  }, [applied, language, complete, start, key, retry, location.resumeId]);
  const page = loaded?.key === key ? loaded.page : null;
  const groups = useMemo(() => {
    const collections = new Map<string, WikiCatalogEntry[]>();
    for (const entry of page?.entries || []) {
      const id = JSON.stringify([entry.collection || entry.title, entry.language]);
      const editions = collections.get(id);
      if (editions) editions.push(entry); else collections.set(id, [entry]);
    }
    return [...collections].map(([id, editions]) => ({id, editions: editions.sort((a,b) => (a.bytes || Infinity) - (b.bytes || Infinity))}));
  }, [page]);
  return <>
    <div className="wiki-topic-head"><h3>{applied ? 'Search results' : 'Wikipedia collections'}</h3>
      {page && <small aria-live="polite">{page.total.toLocaleString()} {page.total === 1 ? 'edition' : 'editions'}</small>}</div>
    <div className="wiki-catalog-list" aria-busy={!page && !error}>
      {groups.map(group => <CatalogCollection key={group.id} editions={group.editions} packs={packs} active={active}
        resume={location.resumeEdition} onDownload={onDownload} onBrowse={onBrowse} />)}
      {page?.total === 0 && <div><p className="wiki-muted">No packs match this search.</p>
        {(applied || complete) && <button className="button" onClick={onClear}>Browse all collections</button>}
      </div>}
      {!page && !error && <p className="wiki-muted" role="status">Searching Kiwix…</p>}
      {error && <p className="wiki-error" role="alert">{error} <button className="button" onClick={() => setRetry(n => n + 1)}>Retry</button></p>}
      {page && (start > 0 || page.next !== null) && <nav className="wiki-pagination" aria-label="Catalog pages">
        <button className="button" disabled={!start} onClick={() => onPage((offsets || []).slice(0,-1))}>Previous page</button>
        <small>{(start + 1).toLocaleString()}–{(page.next ?? page.total).toLocaleString()} of {page.total.toLocaleString()}</small>
        <button className="button" disabled={page.next === null} onClick={() => { if (page.next !== null) onPage([...(offsets || []), page.next]); }}>Next page</button>
      </nav>}
    </div>
  </>;
}
