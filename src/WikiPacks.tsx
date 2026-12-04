import { useEffect, useRef, useState } from 'react';
import { backend } from './backend';
import { Dialog } from './dialogs';
import { Icon } from './icons';
import { WikiCatalog } from './WikiCatalog';
import { WikiBrowser } from './WikiBrowser';
import { wikiLanguageLabel } from './WikiLanguageFilter';
import { type WikiCatalogEntry, type WikiPack, type WikiPackLocation, type WikiProgress, wikiArchiveDirectory, wikiSize } from './wiki-types';
import './wiki.css';

export { WikiBrowser };
export type { WikiHit, WikiPack } from './wiki-types';

const phases: Record<string, string> = {
  starting: 'Preparing pack', articles: 'Saving articles', downloading: 'Downloading', verifying: 'Verifying archive',
  checking: 'Checking saved bytes', paused: 'Download paused', copying: 'Importing archive', titles: 'Reading article titles', indexing: 'Indexing article text',
};

export function WikiPacks({ location, onChange, onBrowse }: {
  location: WikiPackLocation; onChange(next: WikiPackLocation): void; onBrowse(id: string, edition?: WikiCatalogEntry): void;
}) {
  const mounted = useRef(false);
  const requests = useRef(new Set<string>());
  const [packs, setPacks] = useState<WikiPack[]>([]);
  const [active, setActive] = useState<WikiProgress[]>([]);
  const [error, setError] = useState('');
  const [discard, setDiscard] = useState<WikiProgress | null>(null);
  const [remove, setRemove] = useState<WikiPack | null>(null);
  const [removing, setRemoving] = useState(false);
  async function refresh() {
    const [items, jobs] = await Promise.all([backend.invoke<WikiPack[]>('wiki_packs'), backend.invoke<WikiProgress[]>('wiki_progress')]);
    if (mounted.current) { setPacks(items); setActive(jobs); }
  }
  useEffect(() => {
    let alive = true;
    const indexing = new Set<string>();
    let unsubscribe: (() => void) | undefined;
    mounted.current = true;
    async function watch() {
      const unlisten = await backend.listen<WikiProgress>('wiki-progress', event => {
        if (!alive) return;
        setActive(items => [...items.filter(item => item.id !== event.id), ...(event.phase === 'finished' ? [] : [event])]);
        if (event.phase === 'finished' || (event.phase === 'indexing' && !indexing.has(event.id))) {
          if (event.phase === 'finished') indexing.delete(event.id); else indexing.add(event.id);
          void refresh().catch(reason => { if (alive) setError(String(reason)); });
        }
      });
      if (!alive) { unlisten(); return; }
      unsubscribe = unlisten;
      if (alive) await refresh();
    }
    void watch().catch(reason => { if (alive) setError(String(reason)); });
    return () => { alive = false; mounted.current = false; unsubscribe?.(); };
  }, []);
  async function run<T = void>(id: string, command: string, args: Record<string, unknown> = {}) {
    if (requests.current.has(id)) return;
    requests.current.add(id); setError('');
    try { return await backend.invoke<T>(command, args); }
    catch (reason) { if (mounted.current && !String(reason).includes('operation cancelled')) setError(String(reason)); }
    finally { requests.current.delete(id); if (mounted.current) await refresh().catch(report); }
  }
  async function importPack() {
    const pack = await run<WikiPack | null>('import', 'wiki_import');
    if (pack && mounted.current) onChange({installed:true, resumeId:pack.id});
  }
  async function removeSelected() {
    if (!remove || removing) return;
    setRemoving(true); setError('');
    try { await backend.invoke('wiki_remove', { packId: remove.id }); await refresh(); setRemove(null); }
    catch (reason) { if (mounted.current) setError(String(reason)); }
    finally { if (mounted.current) setRemoving(false); }
  }
  const report = (reason: unknown) => { if (mounted.current) setError(String(reason)); };
  return <section className="wiki-packs" aria-label="Wikipedia packs">
    <div className="wiki-section-head">
      <h2>Wikipedia packs</h2>
      <button className="button" onClick={() => void importPack()}><Icon name="folder" />Import .zim…</button>
    </div>
    <div className="wiki-pack-nav">
      <div className="study-tabs" role="group" aria-label="Pack library">
        <button aria-pressed={!location.installed} onClick={() => onChange({...location, installed:false, resumeId:undefined, resumeEdition:undefined})}>Catalog</button>
        <button aria-pressed={!!location.installed} onClick={() => onChange({...location, installed:true, resumeId:undefined, resumeEdition:undefined})}>Downloaded{packs.length > 0 && ` (${packs.length})`}</button>
      </div>
      <a className="wiki-archive-link" href={wikiArchiveDirectory} aria-label="Older editions of Wikipedia on Kiwix" onClick={event => {
        event.preventDefault();
        void backend.invoke('open_source', {source:{id:'',kind:'web',title:'Kiwix Wikipedia archive',url:wikiArchiveDirectory,chatId:null,messageId:null,snippet:''}}).catch(report);
      }}>Older editions <Icon name="external" /></a>
    </div>
    {active.map(job => <div key={job.id} className="wiki-progress"><div className="wiki-progress-line">
      <span>{job.title && `${job.title} · `}{phases[job.phase] || job.phase}{job.total > 0 && ` · ${Math.floor(100 * job.completed / job.total)}%`}</span>
      {job.phase === 'paused' ? <div className="wiki-pack-actions">
        <button className="button primary" onClick={() => void run(job.id, 'wiki_download', { id: job.id })}>Resume</button>
        <button className="button" onClick={() => { setError(''); setDiscard(job); }}>Discard</button></div> :
        <button className="button" onClick={() => void backend.invoke('wiki_cancel', { id: job.id }).catch(report)}>
          {['downloading', 'checking', 'indexing'].includes(job.phase) ? 'Pause' : 'Cancel'}</button>}</div>
      <progress aria-label={phases[job.phase] || job.phase} max={job.total || 1} value={job.total ? job.completed : undefined} /></div>)}
    {error && !remove && !discard && <p role="alert" className="wiki-error">{error}</p>}
    {location.installed ? <section aria-label="Downloaded packs">
      {!packs.length && <div className="wiki-empty">
        <Icon name="book" /><h3>No downloaded packs yet</h3>
        <p>Download a pack from the catalog or import a .zim archive to read offline.</p>
        <button className="button primary" onClick={() => onChange({...location, installed:false, resumeId:undefined, resumeEdition:undefined})}>Find packs</button>
      </div>}
      {packs.map(pack => <div className="wiki-pack-row" key={pack.id}><div><strong>{pack.title}</strong>
        <small>{wikiLanguageLabel(pack.language)} · {pack.articles.toLocaleString()} articles · {wikiSize(pack.bytes)}</small>
        {!pack.searchReady && <small>{pack.indexedArticles.toLocaleString()} of {pack.articles.toLocaleString()} articles indexed</small>}</div>
        <div className="wiki-pack-actions">{!pack.searchReady && !active.some(job => job.id === pack.id && job.phase === 'indexing') &&
          <button className="button" onClick={() => void run(pack.id, 'wiki_index', {packId:pack.id})}>Resume indexing</button>}
          <button className="button" autoFocus={location.resumeId === pack.id} onClick={() => onBrowse(pack.id)}>Browse</button>
          <button className="button" onClick={() => { setError(''); setRemove(pack); }} aria-label={`Remove ${pack.title}`}>Remove</button></div></div>)}
    </section> : <WikiCatalog location={location} onChange={onChange} packs={packs} active={active}
      onDownload={id => void run(id, 'wiki_download', {id})} onBrowse={onBrowse} />}
    {discard && <Dialog title="Discard paused download?" onClose={() => setDiscard(null)}>
      <p>{discard.title || 'This download'} has {wikiSize(discard.completed)} saved on this Mac.</p>
      <div className="dialog-actions"><button className="button quiet" onClick={() => setDiscard(null)}>Keep download</button>
        <button className="button danger" onClick={() => { void run(discard.id, 'wiki_discard_download', { id: discard.id }); setDiscard(null); }}>Discard</button></div></Dialog>}
    {remove && <Dialog title={`Remove ${remove.title}?`} onClose={() => { if (!removing) setRemove(null); }}>
      <p>This removes the downloaded archive and its local search index. Saved notes keep their source references.</p>
      {error && <p className="wiki-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button className="button quiet" disabled={removing} onClick={() => setRemove(null)}>Cancel</button>
      <button className="button danger" disabled={removing} onClick={() => void removeSelected()}>{removing ? 'Removing…' : 'Remove pack'}</button></div></Dialog>}
  </section>;
}
