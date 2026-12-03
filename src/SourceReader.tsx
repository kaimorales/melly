import { useCallback, useEffect, useRef, useState } from 'react';
import { backend } from './backend';
import { Icon } from './icons';
import { FilePageBody, WikiPageBody } from './SourceReaderPage';
import {
  collapseWhitespace, locationLabel, selectedPassage, wikiAddress,
  type FileReaderPage, type ReaderBlock, type ReaderHit, type ReaderPosition, type ReaderReference, type ReaderTarget, type ReaderWiki,
} from './reader-types';
import './reader.css';

export type { ReaderReference, ReaderTarget } from './reader-types';
export { wikiTarget, wikiAddress } from './reader-types';

export interface SourceReaderProps {
  projectId: string;
  source: ReaderTarget;
  onBack(): void;
  onAsk(source: ReaderReference): void;
  onNote(source: ReaderReference): void;
  onNavigate?(source: ReaderTarget): void;
  onPractice?(source: ReaderReference): void;
  onConnections?(source: ReaderReference): void;
}

function Surface({ projectId, source, onBack, onAsk, onNote, onNavigate, onPractice, onConnections }: SourceReaderProps & {onNavigate(source: ReaderTarget): void}) {
  const [place, setPlace] = useState<{page?: number; locator?: string; quote?: string}>({ locator: source.locator, quote: source.quote });
  const [file, setFile] = useState<FileReaderPage | null>(null);
  const [wiki, setWiki] = useState<ReaderWiki | null>(null);
  const [selected, setSelected] = useState<ReaderReference | null>(null);
  const [textMode, setTextMode] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [missing, setMissing] = useState(false);
  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<ReaderHit[]>([]);
  const [searched, setSearched] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [searchBusy, setSearchBusy] = useState(false);
  const searchVersion = useRef(0);
  const viewport = useRef<HTMLDivElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const initial = useRef(true);
  const jump = useRef<{ locator: string; quote: string } | null>(null);
  const [articleVersion, setArticleVersion] = useState(0);
  const wikiCache = useRef<ReaderWiki | null>(null);
  const title = file?.title || wiki?.title || source.title || 'Reader';
  const updatePosition = useCallback((page: number, locator: string) => {
    void backend.invoke('set_reader_progress', { projectId, kind: source.kind, sourceId: source.id, page, locator }).catch(() => {});
  }, [projectId, source.kind, source.id]);

  useEffect(() => {
    let current = true;
    setLoading(true); setError(''); setMissing(false); setSelected(null);
    const load = async () => {
      let wanted = { ...place };
      let saved: ReaderPosition | null = null;
      if (initial.current && !wanted.page && !wanted.locator && !wanted.quote) {
        saved = await backend.invoke<ReaderPosition | null>('reader_progress', { projectId, kind: source.kind, sourceId: source.id }).catch(() => null);
        if (!current) return;
        if (saved) wanted = { page: saved.page, locator: saved.locator };
      }
      initial.current = false;
      let targetTitle = source.title || '';
      let locator = wanted.locator || '';
      let quote = wanted.quote || '';
      let found = true;
      if (source.kind === 'file') {
        const pageArgs = { projectId, fileId: source.id, page: wanted.page ?? null, locator: locator || null, quote: quote || null };
        let data: FileReaderPage;
        try { data = await backend.invoke<FileReaderPage>('reader_file_page', pageArgs); }
        catch (reason) {
          if (!saved || saved.page === 1) throw reason;
          data = await backend.invoke<FileReaderPage>('reader_file_page', { ...pageArgs, page: 1, locator: null, quote: null });
        }
        if (!current) return;
        targetTitle = data.title; found = !data.anchorMissing;
        if (quote && found) {
          const matching = data.blocks.find(b => b.locator === locator && collapseWhitespace(b.text).includes(collapseWhitespace(quote)))
            || data.blocks.find(b => collapseWhitespace(b.text).includes(collapseWhitespace(quote)));
          if (matching) locator = matching.locator;
          else if (!locator && data.format === 'pdf') locator = 'page:' + data.page;
        }
        setFile(data); setWiki(null);
        updatePosition(data.page, locator);
      } else {
        const data = wikiCache.current || await backend.invoke<ReaderWiki>('wiki_article', wikiAddress(source.id));
        if (!current) return;
        wikiCache.current = data;
        targetTitle = data.title;
        if (quote) {
          const matches = data.sections.filter(sec => sec.paragraphs.some(p => collapseWhitespace(p).includes(collapseWhitespace(quote))));
          const match = matches.find(sec => sec.id === locator) || (matches.length === 1 ? matches[0] : undefined);
          found = !!match;
          if (match) locator = match.id;
        } else if (locator && !data.sections.some(sec => sec.id === locator)) {
          found = false;
        }
        setWiki(data); setFile(null);
        if (locator && found) updatePosition(1, locator);
      }
      if (found && quote && locator) setSelected({ kind: source.kind, id: source.id, title: targetTitle, locator, quote });
      if (!found && (quote || locator)) setMissing(true);
      jump.current = found ? { locator, quote } : null;
      setArticleVersion(v => v + 1);
    };
    void load().catch(reason => { if (current) setError(String(reason)); }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [projectId, source.id, source.kind, source.title, place, updatePosition]);

  useEffect(() => {
    const pane = viewport.current;
    if (!pane || loading) return;
    const target = jump.current;
    if (!target) { pane.scrollTop = 0; return; }
    const matching = [...pane.querySelectorAll<HTMLElement>('[data-reader-locator]')].filter(n => n.dataset.readerLocator === target.locator);
    const exact = target.quote && matching.find(n => {
      const line = collapseWhitespace(n.textContent || ''), quote = collapseWhitespace(target.quote);
      return !!line && (line.includes(quote) || quote.includes(line));
    });
    const section = [...pane.querySelectorAll<HTMLElement>('[data-reader-section]')].find(n => n.dataset.readerSection === target.locator);
    const node = exact || section || matching[0];
    if (node) node.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    else pane.scrollTop = 0;
  }, [articleVersion, loading, textMode]);

  useEffect(() => {
    if (!wiki || !viewport.current || loading) return;
    const pane = viewport.current;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const remember = () => {
      if (timeout) clearTimeout(timeout);
      timeout = setTimeout(() => {
        const top = pane.getBoundingClientRect().top;
        const section = [...pane.querySelectorAll<HTMLElement>('[data-reader-section]')].find(n => n.getBoundingClientRect().bottom > top + 24);
        if (section?.dataset.readerSection) updatePosition(1, section.dataset.readerSection);
      }, 300);
    };
    pane.addEventListener('scroll', remember, { passive: true });
    return () => { if (timeout) clearTimeout(timeout); pane.removeEventListener('scroll', remember); };
  }, [wiki, loading, updatePosition]);

  useEffect(() => {
    if (finding) searchField.current?.focus();
  }, [finding]);
  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault(); setFinding(true); searchField.current?.focus();
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => { window.removeEventListener('keydown', shortcut); searchVersion.current++; };
  }, []);

  const pick = ({ locator, text }: ReaderBlock) => {
    if (new TextEncoder().encode(text).length > 8192) { setSearchError('Select a shorter passage (up to 8 KiB).'); return; }
    setSearchError('');
    setSelected({ kind: source.kind, id: source.id, locator, title, quote: text });
    setMissing(false);
  };
  const capture = () => {
    if (!viewport.current) return;
    const chosen = selectedPassage(viewport.current);
    if (chosen) pick({ locator: chosen.locator, label: '', text: chosen.quote });
    else {
      const current = window.getSelection();
      if (current && !current.isCollapsed && current.anchorNode && viewport.current.contains(current.anchorNode)) {
        setSelected(null);
        setSearchError('Choose a passage within one section, up to 8 KiB.');
      }
    }
  };
  const find = async () => {
    const term = collapseWhitespace(query);
    const version = ++searchVersion.current;
    setHits([]); setSearchError(''); setSearched(false);
    if (!term) return;
    setSearchBusy(true);
    try {
      const matches = wiki ? wiki.sections.flatMap(sec => sec.paragraphs.filter(p => collapseWhitespace(p).toLowerCase().includes(term.toLowerCase())).map(p => ({
        page: 1, locator: sec.id, label: sec.heading || 'Introduction', quote: p, snippet: p.slice(0, 180),
      }))).slice(0, 50) : await backend.invoke<ReaderHit[]>('reader_find', { projectId, fileId: source.id, query: term });
      if (version === searchVersion.current) { setHits(matches); setSearched(true); }
    } catch (reason) { if (version === searchVersion.current) setSearchError(String(reason)); }
    finally { if (version === searchVersion.current) setSearchBusy(false); }
  };
  const closeFind = () => {
    searchVersion.current++; setFinding(false); setHits([]); setSearchError(''); setSearched(false); setSearchBusy(false);
  };

  return <section className="source-reader" aria-label="Source reader">
    <header className="reader-bar">
      <button className="reader-back" type="button" onClick={onBack}><Icon name="chevron" />Back</button>
      <span className="reader-origin">{source.kind === 'wiki' ? 'Offline Wikipedia' : file?.format === 'pdf' ? 'Project PDF' : 'Project file'}</span>
      <div className="reader-right">
        {file?.format === 'pdf' && <div className="reader-mode" aria-label="PDF display">
          <button aria-pressed={!textMode} onClick={() => setTextMode(false)}>Page</button>
          <button aria-pressed={textMode} onClick={() => setTextMode(true)}>Text</button>
        </div>}
        <button type="button" className="icon-button" aria-label="Find in source" title="Find in source" onClick={() => finding ? closeFind() : setFinding(true)}><Icon name="search" /></button>
      </div>
    </header>
    {finding && <div className="reader-finder" role="search">
      <form onSubmit={e => { e.preventDefault(); void find(); }}>
        <input aria-label="Find text in this source" placeholder="Find in this source…" ref={searchField} maxLength={150} value={query}
          onChange={e => { searchVersion.current++; setQuery(e.target.value); setSearchBusy(false); setSearched(false); setHits([]); setSearchError(''); }}
          onKeyDown={e => { if (e.key === 'Escape') closeFind(); }} />
        <button className="button" disabled={searchBusy || !query.trim() || loading}>Find</button>
        <button className="icon-button" type="button" aria-label="Close find" onClick={closeFind}><Icon name="close" /></button>
      </form>
      {searched && !hits.length && <p role="status">No matching passage.</p>}
      {!!hits.length && <ul>{hits.map((hit, i) => <li key={i}><button onClick={() => { closeFind(); setPlace(hit); }}><strong>{hit.label}</strong>{hit.snippet}</button></li>)}</ul>}
    </div>}
    {searchError && <p className="reader-error" role="alert">{searchError}</p>}
    <div ref={viewport} className="reader-viewport" onPointerUp={capture} onKeyUp={capture}>
      <div className="reader-page-head"><h1>{title}</h1>
        {file && !loading && <div className="reader-pagination">
          <button className="icon-button" aria-label="Previous page" disabled={file.page <= 1} onClick={() => setPlace({ page: file.page - 1 })}><Icon name="chevron" /></button>
          <span>{file.format === 'pdf' ? 'Page' : 'Part'} {file.page} of {file.pageCount}</span>
          <button className="icon-button" aria-label="Next page" disabled={file.page >= file.pageCount} onClick={() => setPlace({ page: file.page + 1 })}><Icon name="chevron" /></button>
        </div>}
      </div>
      {loading ? <p className="reader-state" role="status">Opening source…</p> : error ? <p className="reader-error" role="alert">{error}</p> : <>
        {missing && <p className="reader-state" role="status">The saved passage is no longer at this location. Select its current text to continue.</p>}
        {file && <FilePageBody data={file} textMode={textMode} selection={selected} onSelect={pick} />}
        {wiki && <WikiPageBody article={wiki} selection={selected} onSelect={pick} onNavigate={onNavigate} />}
      </>}
    </div>
    {selected && !loading && !error ? <footer className="reader-selection" aria-label="Selected passage actions">
      <div className="reader-excerpt"><small>{wiki ? wiki.sections.find(sec => sec.id === selected.locator)?.heading || 'Article passage' : locationLabel(selected.locator)}</small>
        <q>{selected.quote}</q></div>
      <div className="reader-action-row">
        <button className="button" onClick={() => onAsk(selected)}><Icon name="message" />Ask in chat</button>
        <button className="button" onClick={() => onNote(selected)}><Icon name="edit" />Add note</button>
        {onPractice && <button className="button quiet" onClick={() => onPractice(selected)}>Try it myself</button>}
        {onConnections && <button className="button quiet" onClick={() => onConnections(selected)}>Connections</button>}
      </div></footer> : !loading && !error && <footer className="reader-hint">Select a passage to ask a question or write a note.</footer>}
  </section>;
}

export function SourceReader(props: SourceReaderProps) {
  const key = JSON.stringify([props.projectId, props.source.kind, props.source.id, props.source.locator, props.source.quote]);
  return <ReaderHistory key={key} {...props} />;
}
function ReaderHistory(props: SourceReaderProps) {
  const [stack, setStack] = useState<ReaderTarget[]>([props.source]);
  const active = stack[stack.length - 1];
  return <Surface key={JSON.stringify(active)} {...props} source={active}
    onNavigate={props.onNavigate || (s => setStack(history => [...history, s]))}
    onBack={() => stack.length > 1 ? setStack(history => history.slice(0, -1)) : props.onBack()} />;
}
