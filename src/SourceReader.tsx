import { useCallback, useEffect, useRef, useState } from 'react';
import { backend } from './backend';
import { Icon } from './icons';
import { ReaderAnnotations } from './ReaderAnnotations';
import { FilePageBody, WikiPageBody } from './SourceReaderPage';
import { ArticleContents, ReaderPagination } from './SourceReaderNavigation';
import {
  collapseWhitespace, containsLocation, locationLabel, selectedPassage, wikiAddress,
  type FileReaderPage, type ReaderBlock, type ReaderHit, type ReaderPosition, type ReaderReference, type ReaderTarget, type ReaderWiki,
} from './reader-types';
import { ReaderDiscussion, type TutorFeedbackRequest, type TutorRoute } from './ReaderDiscussion';
import { recognizedConcept, type ReaderExercise } from './reader-exercise';
import { knowledge } from './knowledge-api';
import { ReaderPractice } from './ReaderPractice';
import { describeLocation } from './study-types';
import type { Chat } from './types';
import './reader-tutor.css';
import { articleHits } from './reader-search';
import './reader.css';

export type { ReaderReference, ReaderTarget } from './reader-types';
export { wikiTarget, wikiAddress } from './reader-types';

const passagePrompts = {
  ask: 'Choose a passage to ask about.',
  note: 'Choose a passage for your note.',
  practice: 'Choose a passage to practice.',
  connections: 'Choose a passage to see its connections.',
};
type PassageAction = keyof typeof passagePrompts;

function firstVisible(pane: HTMLElement, selector: string) {
  const top = pane.getBoundingClientRect().top + 24;
  return [...pane.querySelectorAll<HTMLElement>(selector)].find(item => item.getBoundingClientRect().bottom > top);
}

export interface SourceReaderProps {
  newExample?:boolean;
  projectId: string;
  tutor?: {route:TutorRoute | null; onSettings():void; onFull(chat:Chat,source:ReaderReference):void; onMap(concept:string, source:ReaderReference):void};
  source: ReaderTarget;
  onBack(): void;
  onStudyInProject?(target: ReaderTarget): void;
  onAsk(source: ReaderReference): void;
  onNote(source: ReaderReference): void;
  onOpenNote?(id: string, source: ReaderReference): void;
  onNavigate?(source: ReaderTarget): void;
  onPractice?(source: ReaderReference): void;
  onConnections?(source: ReaderReference): void;
}

function Surface({ projectId, source, tutor, newExample, onBack, onAsk, onNote, onNavigate, onPractice, onConnections, onOpenNote, onStudyInProject }: SourceReaderProps & {onNavigate(source: ReaderTarget): void}) {
  const [place, setPlace] = useState<{page?: number; locator?: string; quote?: string}>({ locator: source.locator, quote: source.quote });
  const [file, setFile] = useState<FileReaderPage | null>(null);
  const [wiki, setWiki] = useState<ReaderWiki | null>(null);
  const [selected, setSelected] = useState<ReaderReference | null>(null);
  const [choosing, setChoosing] = useState<PassageAction | null>(null);
  const actionButton = useRef<HTMLButtonElement | null>(null);
  const [rail, setRail] = useState<{mode:'ask'|'practice'; source:ReaderReference; feedback?:TutorFeedbackRequest; makeQuestion?:boolean; exercise?:ReaderExercise} | null>(()=>
    newExample && tutor && source.title && source.quote && source.locator!==undefined
      ? {mode:'ask',source:{kind:source.kind,id:source.id,title:source.title,locator:source.locator,quote:source.quote},makeQuestion:true} : null);
  const [covered, setCovered] = useState(false);
  const railOpener = useRef<HTMLElement | null>(null);
  const openRail = (mode:'ask'|'practice', passage:ReaderReference) => {
    railOpener.current = actionButton.current;
    setCovered(mode === 'practice'); setRail({mode,source:passage});
  };
  const closeRail = () => {
    setRail(null); setCovered(false);
    requestAnimationFrame(() => railOpener.current?.focus({preventScroll:true}));
  };
  const [textMode, setTextMode] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [missing, setMissing] = useState(false);
  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<ReaderHit[]>([]);
  const [searched, setSearched] = useState(false);
  const [activeHit, setActiveHit] = useState(-1);
  const [searchError, setSearchError] = useState('');
  const [searchBusy, setSearchBusy] = useState(false);
  const searchVersion = useRef(0);
  const viewport = useRef<HTMLDivElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const initial = useRef(true);
  const remembered = useRef(false);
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
          const matching = data.blocks.find(b => collapseWhitespace(b.text).includes(collapseWhitespace(quote)));
          locator = data.resolvedLocator || locator || matching?.locator || (data.format === 'pdf' ? 'page:' + data.page : '');
        }
        setFile(data); setWiki(null);
        updatePosition(data.page, locator);
      } else {
        const data = wikiCache.current || await backend.invoke<ReaderWiki>('wiki_article', wikiAddress(source.id));
        if (!current) return;
        wikiCache.current = data;
        targetTitle = data.title;
        if (quote) {
          const needle = collapseWhitespace(quote);
          const matches = data.sections.filter(sec => collapseWhitespace(sec.paragraphs.join(' ')).includes(needle));
          const match = matches.find(sec => sec.id === locator) || (matches.length === 1 ? matches[0] : undefined);
          found = !!match;
          if (match) locator = match.id;
        } else if (locator && !data.sections.some(sec => sec.id === locator)) {
          found = false;
        }
        setWiki(data); setFile(null);
        if (locator && found) updatePosition(1, locator);
      }
      if (!remembered.current) {
        remembered.current = true;
        void backend.invoke('library_remember', {
          projectId: projectId || null,
          location: { kind: source.kind, id: source.id, locator },
          title: targetTitle,
        }).catch(() => {});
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
    const matching = [...pane.querySelectorAll<HTMLElement>('[data-reader-locator]')].filter(n => containsLocation(n.dataset.readerLocator || '', target.locator));
    const exact = target.quote && matching.find(n => {
      const line = collapseWhitespace(n.textContent || ''), quote = collapseWhitespace(target.quote);
      return !!line && (line.includes(quote) || quote.includes(line));
    });
    const section = [...pane.querySelectorAll<HTMLElement>('[data-reader-section]')].find(n => n.dataset.readerSection === target.locator);
    const node = pane.querySelector('[data-reader-match-active]') || exact || section || matching[0];
    if (node) node.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    else pane.scrollTop = 0;
  }, [articleVersion, loading, textMode]);

  useEffect(() => {
    if (!viewport.current || loading || (!wiki && file?.format !== 'text')) return;
    const pane = viewport.current;
    const selector = wiki ? '[data-reader-section]' : '[data-passage-text]';
    const page = file?.page || 1;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const saveVisible = () => {
      timeout = undefined;
      const item = firstVisible(pane, selector);
      const locator = item?.dataset.readerSection || item?.dataset.readerLocator;
      if (locator) updatePosition(page, locator);
    };
    const remember = () => {
      clearTimeout(timeout);
      timeout = setTimeout(saveVisible, 250);
    };
    pane.addEventListener('scroll', remember, { passive: true });
    return () => {
      pane.removeEventListener('scroll', remember);
      if (timeout) { clearTimeout(timeout); saveVisible(); }
    };
  }, [wiki, file, loading, updatePosition]);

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

  function performAction(action: PassageAction, passage: ReaderReference) {
    setChoosing(null);
    switch (action) {
      case 'ask': return tutor ? openRail('ask', passage) : onAsk(passage);
      case 'note': return onNote(passage);
      case 'practice': return tutor ? openRail('practice', passage) : onPractice?.(passage);
      case 'connections': return onConnections?.(passage);
    }
  }
  function chooseAction(action: PassageAction, button: HTMLButtonElement, keyboard: boolean) {
    actionButton.current = button;
    if (selected) return performAction(action, selected);
    if (choosing === action) return cancelChoice();
    setChoosing(action);
    // Scanned PDFs expose recognized words in Text view. Its paragraph controls
    // also let keyboard users pick a passage without positioning a mouse.
    if (file?.image && (keyboard || !file.image.lines.length)) setTextMode(true);
    if (keyboard) requestAnimationFrame(() => viewport.current?.querySelector<HTMLButtonElement>('.reader-pick')?.focus());
  }
  function cancelChoice() {
    setChoosing(null);
    actionButton.current?.focus({preventScroll:true});
  }
  const pick = ({ locator, text }: ReaderBlock) => {
    if (new TextEncoder().encode(text).length > 8192) { setSearchError('Select a shorter passage (up to 8 KiB).'); return; }
    setSearchError('');
    const passage:ReaderReference = { kind:source.kind, id:source.id, locator, title, quote:text };
    setSelected(passage);
    const concept = recognizedConcept(passage);
    if (projectId && concept) {
      void knowledge.encounter(projectId,concept,passage).catch(reason => setSearchError(String(reason)));
    }
    setMissing(false);
    if (choosing) performAction(choosing, passage);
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
  const showHit = (index: number) => {
    if (!hits.length) return;
    const next = (index + hits.length) % hits.length;
    setActiveHit(next);
    setPlace(hits[next]);
  };
  useEffect(() => {
    if (!finding || !hits.length) return;
    const advance = (e: KeyboardEvent) => {
      if (e.key === 'F3' || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'g')) {
        e.preventDefault();
        const next = (activeHit + (e.shiftKey ? -1 : 1) + hits.length) % hits.length;
        setActiveHit(next);
        setPlace(hits[next]);
      }
    };
    window.addEventListener('keydown', advance);
    return () => window.removeEventListener('keydown', advance);
  }, [finding, hits, activeHit]);
  const find = async () => {
    const term = collapseWhitespace(query);
    const version = ++searchVersion.current;
    setHits([]); setSearchError(''); setSearched(false);
    if (!term) return;
    setSearchBusy(true);
    try {
      const matches = wiki ? articleHits(wiki, term) : await backend.invoke<ReaderHit[]>('reader_find', { projectId, fileId: source.id, query: term });
      if (version === searchVersion.current) {
        setHits(matches); setSearched(true);
        setActiveHit(matches.length ? 0 : -1);
        if (matches.length) setPlace(matches[0]);
      }
    } catch (reason) { if (version === searchVersion.current) setSearchError(String(reason)); }
    finally { if (version === searchVersion.current) setSearchBusy(false); }
  };
  const closeFind = () => {
    searchVersion.current++; setFinding(false); setHits([]); setSearchError(''); setSearched(false); setSearchBusy(false);
  };

  const openTutorSource = (target: ReaderReference) => {
    if (target.kind === source.kind && target.id === source.id) {
      setPlace({locator:target.locator,quote:target.quote});
      requestAnimationFrame(() => viewport.current?.focus({preventScroll:true}));
    } else onNavigate(target);
  };
  const readable = file ? !!(file.blocks.length || file.image?.lines.length) : wiki?.sections.some(s => s.paragraphs.length);
  return <section className="source-reader" aria-label="Source reader" onKeyDown={event => {
    if (choosing && event.key === 'Escape') { event.preventDefault(); cancelChoice(); }
  }}><div className="reader-columns">
    <div className="reader-reading-pane">
    {rail && covered && <div className="reader-cover">Passage covered during recall</div>}
    <div className="reader-document" inert={!!rail && covered} data-covered={!!rail && covered || undefined}>
    <header className="reader-bar">
      <button className="reader-back" type="button" onClick={onBack}><Icon name="chevron" />Back</button>
      <span className="reader-origin">{source.kind === 'wiki' ? 'Offline Wikipedia' : file?.format === 'pdf' ? 'Project PDF' : 'Project file'}</span>
      <div className="reader-right">
        {wiki && !loading && !rail && onStudyInProject && <button className="text-action" onClick={() => {
          const pane = viewport.current;
          const section = pane && firstVisible(pane, '[data-reader-section]');
          onStudyInProject(selected || {kind:source.kind, id:source.id, title, locator:section?.dataset.readerSection});
        }}>Study in a project</button>}
        {file?.format === 'pdf' && <div className="reader-mode" aria-label="PDF display">
          <button aria-pressed={!textMode} onClick={() => setTextMode(false)}>Page</button>
          <button aria-pressed={textMode} onClick={() => setTextMode(true)}>Text</button>
        </div>}
        <button type="button" className="icon-button" aria-label="Find in source" title="Find in source" onClick={() => finding ? closeFind() : setFinding(true)}><Icon name="search" /></button>
      </div>
    </header>
    {projectId && onOpenNote && !loading && !error && <ReaderAnnotations projectId={projectId} kind={source.kind} sourceId={source.id}
      title={title} file={file} article={wiki} onOpen={onOpenNote} />}
    {finding && <div className="reader-finder" role="search">
      <form onSubmit={e => { e.preventDefault(); if (hits.length) showHit(activeHit + 1); else void find(); }}>
        <input aria-label="Find text in this source" placeholder="Find in this source…" ref={searchField} maxLength={150} value={query}
          onChange={e => { searchVersion.current++; setQuery(e.target.value); setSearchBusy(false); setSearched(false); setHits([]); setSearchError(''); }}
          onKeyDown={e => {
            if (e.key === 'Escape') closeFind();
            else if (e.key === 'Enter' && hits.length) {
              e.preventDefault(); showHit(activeHit + (e.shiftKey ? -1 : 1));
            }
          }} />
        {hits.length ? <div className="reader-find-navigation">
          <span role="status" aria-live="polite">{activeHit + 1} of {hits.length}{hits.length === 50 ? '+' : ''}</span>
          <button type="button" className="icon-button" aria-label="Previous match" onClick={() => showHit(activeHit - 1)}><Icon name="chevron" /></button>
          <button type="button" className="icon-button" aria-label="Next match" onClick={() => showHit(activeHit + 1)}><Icon name="chevron" /></button>
        </div> : <button className="button" disabled={searchBusy || !query.trim() || loading}>Find</button>}
        <button className="icon-button" type="button" aria-label="Close find" onClick={closeFind}><Icon name="close" /></button>
      </form>
      {searched && !hits.length && <p role="status">No matching passage.</p>}
      {!!hits.length && <ul>{hits.map((hit, i) => <li key={i}><button aria-current={activeHit === i || undefined} onClick={() => showHit(i)}><strong>{hit.label}</strong>{hit.snippet}</button></li>)}</ul>}
    </div>}
    {searchError && <p className="reader-error" role="alert">{searchError}</p>}
    <div ref={viewport} tabIndex={-1} className="reader-viewport" data-choosing={!!choosing || undefined} onPointerUp={capture} onKeyUp={capture}>
      <div className="reader-page-head"><h1>{title}</h1>
        {file && !loading && <ReaderPagination data={file} go={page=>setPlace({page})} />}
        {wiki && !loading && <ArticleContents article={wiki} go={locator=>setPlace({locator})} />}
      </div>
      {loading ? <p className="reader-state" role="status">Opening source…</p> : error ? <div className="reader-recovery"><p className="reader-error" role="alert">{error}</p>
        {source.quote && <><h3>Saved excerpt</h3><blockquote>{source.quote}</blockquote></>}
      </div> : <>
        {missing && <p className="reader-state" role="status">The saved passage is no longer at this location. Select its current text to continue.</p>}
        {file && <FilePageBody data={file} textMode={textMode} selection={selected} onSelect={pick} />}
        {wiki && <WikiPageBody article={wiki} selection={selected} onSelect={pick} onNavigate={onNavigate} choosingPassage={!!choosing}
          query={finding && searched ? query : undefined} hits={hits} hit={hits[activeHit]} />}
      </>}
    </div>
    {readable && !loading && !error && <footer className="reader-selection" aria-label={selected ? 'Selected passage actions' : 'Reading actions'}>
      {selected ? <div className="reader-excerpt"><small>{wiki ? wiki.sections.find(sec => sec.id === selected.locator)?.heading || 'Article passage' : locationLabel(selected.locator)}</small>
        <q>{selected.quote}</q></div> : <span className="reader-action-prompt" aria-live="polite">{choosing ? passagePrompts[choosing] : 'Select text or choose an action.'}</span>}
      <div className="reader-action-row">
        <button className="button" aria-pressed={choosing === 'ask' || undefined} onClick={e => chooseAction('ask', e.currentTarget, !e.detail)}><Icon name="message" />{tutor ? 'Ask' : 'Ask in chat'}</button>
        <button className="button" aria-pressed={choosing === 'note' || undefined} onClick={e => chooseAction('note', e.currentTarget, !e.detail)}><Icon name="edit" />Add note</button>
        {onPractice && <button className="button quiet" aria-pressed={choosing === 'practice' || undefined} onClick={e => chooseAction('practice', e.currentTarget, !e.detail)}>Try it myself</button>}
        {onConnections && <button className="button quiet" aria-pressed={choosing === 'connections' || undefined} onClick={e => chooseAction('connections', e.currentTarget, !e.detail)}>Connections</button>}
        {choosing && <button className="text-action" onClick={cancelChoice}>Cancel</button>}
      </div></footer>}
    </div></div>
    {rail && tutor && <aside className="reader-tutor" aria-label="Passage tutor"
      onKeyDown={e => { if (e.key === 'Escape' && !e.defaultPrevented) {e.preventDefault();closeRail();} }}>
      <header className="tutor-heading"><div><h2>{rail.mode === 'ask' ? 'Ask about this passage' : 'Try it yourself'}</h2>
        <small>{rail.source.title} · {describeLocation(rail.source)}</small></div>
        <button type="button" aria-label="Close tutor" className="icon-button" onClick={closeRail}><Icon name="close"/></button></header>
      {rail.mode === 'ask' ? <ReaderDiscussion key={JSON.stringify([rail.source.id,rail.source.locator,rail.source.quote,rail.feedback?.prompt])} projectId={projectId} source={rail.source}
        article={wiki} onConcept={name => tutor.onMap(name,rail.source)} route={tutor.route} onSettings={tutor.onSettings} onFull={tutor.onFull} onOpen={openTutorSource} feedback={rail.feedback} makeQuestion={rail.makeQuestion}
        onExercise={exercise => {setCovered(true);setRail({source:rail.source,mode:'practice',exercise});}}/>
      : <ReaderPractice key={JSON.stringify([rail.source.id,rail.source.locator,rail.source.quote])} projectId={projectId} source={rail.source} onCover={setCovered} initialExercise={rail.exercise}
          onDiscuss={feedback => {setCovered(false);setRail({source:rail.source,mode:'ask',feedback,makeQuestion:!feedback});}} onWriteOwn={() => onPractice?.(rail.source)}
          onMap={concept => tutor.onMap(concept,rail.source)}/>}
    </aside>}
    </div></section>;
}

export function SourceReader(props: SourceReaderProps) {
  const key = JSON.stringify([props.projectId, props.source.kind, props.source.id, props.source.locator, props.source.quote,props.newExample]);
  return <ReaderHistory key={key} {...props} />;
}
function ReaderHistory(props: SourceReaderProps) {
  const [stack, setStack] = useState<ReaderTarget[]>([props.source]);
  const active = stack[stack.length - 1];
  return <Surface key={JSON.stringify(active)} {...props} source={active} newExample={props.newExample && active===props.source}
    onNavigate={props.onNavigate || (s => setStack(history => [...history, s]))}
    onBack={() => stack.length > 1 ? setStack(history => history.slice(0, -1)) : props.onBack()} />;
}
