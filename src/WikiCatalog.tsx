import { useEffect, useMemo, useRef, useState } from 'react';
import { backend } from './backend';
import { Icon } from './icons';
import { WikiLanguageFilter, wikiLanguageLabel } from './WikiLanguageFilter';
import { CatalogCollection } from './WikiCatalogCollection';
import type { WikiCatalogEntry, WikiCatalogPage, WikiPack, WikiPackLocation, WikiProgress } from './wiki-types';

// Keep the last viewed results available when returning from an installed article, even offline.
let lastPage: {key:string; page:WikiCatalogPage} | null = null;

export function WikiCatalog({location, onChange, packs, active, onDownload, onBrowse}: {
  location: WikiPackLocation;
  onChange(next: WikiPackLocation): void;
  packs: WikiPack[];
  active: WikiProgress[];
  onDownload(id: string): void;
  onBrowse(id: string, edition?: WikiCatalogEntry): void;
}) {
  const applied = location.query || '';
  const language = location.language || '';
  const complete = !!location.complete;
  const offsets = location.offsets;
  const start = offsets?.at(-1) || 0;
  const key = JSON.stringify([applied, language, complete, start]);
  const [query, setQuery] = useState(applied);
  const [loaded, setLoaded] = useState<typeof lastPage>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (!location.resumeId) input.current?.focus({preventScroll:true}); }, [location.resumeId]);
  useEffect(() => {
    let live = true;
    setError('');
    if (location.resumeId && lastPage?.key === key && retry === 0) {
      setLoaded(lastPage);
      return;
    }
    backend.invoke<WikiCatalogPage>('wiki_catalog', {query:applied, language, complete, start}).then(page => {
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
    return [...collections].map(([id, editions]) => ({id, editions:editions.sort((a,b) => (a.bytes || Infinity) - (b.bytes || Infinity))}));
  }, [page]);
  function search(text: string, code: string, wholeOnly = complete) {
    const next = text.trim();
    setQuery(next);
    if (applied === next && language === code && complete === wholeOnly && start === 0 && error) setRetry(n => n + 1);
    else onChange({query:next, language:code, complete:wholeOnly});
  }
  function goTo(nextOffsets: number[]) {
    onChange({query:applied, language, complete, offsets:nextOffsets});
    input.current?.scrollIntoView({block:'nearest'});
    input.current?.focus({preventScroll:true});
  }
  function chooseLanguage(code: string) {
    const term = query.trim().toLocaleLowerCase();
    const isLanguageQuery = code && [code, wikiLanguageLabel(code).toLocaleLowerCase(), Intl.getCanonicalLocales(code)[0]].includes(term);
    search(isLanguageQuery ? '' : query, code);
  }
  return <section aria-label="Wikipedia pack catalog">
    <form className="wiki-catalog-query" onSubmit={event => { event.preventDefault(); search(query, language); }}>
      <Icon name="search" /><input ref={input} aria-label="Find a Wikipedia pack" type="search" placeholder="Search by subject or collection…" maxLength={128} value={query} onChange={event => setQuery(event.target.value)} />
      <button className="button" type="submit">Search</button>
    </form>
    <div className="wiki-catalog-filters"><div className="wiki-catalog-controls">
      <WikiLanguageFilter value={language} onChange={chooseLanguage} />
      <label className="wiki-complete"><input type="checkbox" checked={complete} onChange={e => search(query, language, e.target.checked)}/>Full Wikipedias only</label>
      </div>
      {page && <small aria-live="polite">{page.total.toLocaleString()} {page.total === 1 ? 'edition' : 'editions'}</small>}
    </div>
    <div className="wiki-catalog-list" aria-busy={!page && !error}>
      {groups.map(group => <CatalogCollection key={group.id} editions={group.editions} active={active} packs={packs} onDownload={onDownload} onBrowse={onBrowse} resume={location.resumeEdition} />)}
      {page?.total === 0 && <div><p className="wiki-muted">No packs match this search. Try a broader subject or choose a language above.</p>
        {(applied || language || complete) && <button className="text-action" onClick={() => search('', '', false)}>Browse all collections</button>}
      </div>}
      {!page && !error && <p className="wiki-muted" role="status">Searching Kiwix…</p>}
      {error && <p className="wiki-error" role="alert">{error} <button className="text-action" onClick={() => setRetry(n => n + 1)}>Retry</button></p>}
      {page && (start > 0 || page.next !== null) && <nav className="wiki-pagination" aria-label="Catalog pages">
        <button className="text-action" disabled={!start} onClick={() => goTo((offsets || []).slice(0,-1))}>Previous page</button>
        <small>{(start + 1).toLocaleString()}–{(page.next ?? page.total).toLocaleString()} of {page.total.toLocaleString()}</small>
        <button className="text-action" disabled={page.next === null} onClick={() => { if (page.next !== null) goTo([...(offsets || []), page.next]); }}>Next page</button>
      </nav>}
    </div>
  </section>;
}
