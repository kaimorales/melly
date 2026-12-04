import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { backend } from './backend';
import { Dialog } from './dialogs';
import type { WikiPack, WikiProgress } from './wiki-types';
import './wiki-article-picker.css';

interface ArticleMatch { id:number; title:string; words:number }
interface Props { topic:string; onBrowse:(id:string)=>void }

export function WikiArticlePicker({topic, onBrowse}: Props) {
  const [open,setOpen] = useState(false);
  return <>
    <button className="button wiki-choose-articles" onClick={() => setOpen(true)}>Choose articles</button>
    {open && createPortal(<ArticleDialog topic={topic} onClose={() => setOpen(false)} onBrowse={onBrowse}/>, document.body)}
  </>;
}

function ArticleDialog({topic,onClose,onBrowse}: Props & {onClose:()=>void}) {
  const [term,setTerm] = useState(topic);
  const [search,setSearch] = useState({query:topic.trim(), attempt:0});
  const [name,setName] = useState(topic.slice(0,100));
  const [matches,setMatches] = useState<ArticleMatch[]>([]);
  const [chosen,setChosen] = useState<ArticleMatch[]>([]);
  const [loading,setLoading] = useState(true);
  const [searchError,setSearchError] = useState('');
  const [saveError,setSaveError] = useState('');
  const [saving,setSaving] = useState(false);
  const [completed,setCompleted] = useState(0);
  const [stopping,setStopping] = useState(false);
  const job = useRef<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  },[]);
  useEffect(() => {
    if (!saving) return;
    let active = true;
    const subscription = backend.listen<WikiProgress>('wiki-progress',event => {
      if (!active || event.id !== job.current) return;
      if (event.phase === 'articles') setCompleted(event.completed);
      if (event.phase === 'indexing') setCompleted(chosen.length);
    }).catch(()=>undefined);
    return () => { active = false; void subscription.then(stop=>stop?.()); };
  },[saving,chosen.length]);
  useEffect(() => {
    let current = true;
    setSearchError(''); setMatches([]); setLoading(true);
    backend.invoke<ArticleMatch[]>('wiki_find_articles',{query:search.query})
      .then(rows => { if (current) setMatches(rows); })
      .catch(err => { if (current) setSearchError(String(err)); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  },[search]);
  function toggle(article: ArticleMatch) {
    setSaveError('');
    setChosen(items => items.some(item => item.id === article.id) ? items.filter(item => item.id !== article.id) : [...items,article]);
  }
  async function save() {
    if (job.current || !chosen.length || !name.trim()) return;
    const jobId = crypto.randomUUID();
    job.current = jobId; setCompleted(0); setSaving(true); setSaveError('');
    try {
      const pack = await backend.invoke<WikiPack>('wiki_save_articles',{name:name.trim(),ids:chosen.map(item=>item.id),jobId});
      if (mounted.current) { onClose(); onBrowse(pack.id); }
    } catch (err) {
      if (mounted.current) setSaveError(String(err).includes('operation cancelled') ? 'Saving stopped. Your selection is still here.' : String(err));
    } finally {
      job.current = null;
      if (mounted.current) { setSaving(false); setStopping(false); }
    }
  }
  function close() {
    if (!job.current) { onClose(); return; }
    if (!stopping) {
      setStopping(true);
      void backend.invoke('wiki_cancel',{id:job.current}).catch(err => { if (mounted.current) {setStopping(false);setSaveError(String(err));} });
    }
  }
  return <Dialog className="wiki-article-dialog" title="Choose Wikipedia articles" onClose={close} closeLabel={saving ? 'Stop saving' : 'Close dialog'}>
    <p className="wiki-selection-help">Save selected articles as a text-only offline pack.</p>
    <form className="wiki-selection-search" onSubmit={e => {e.preventDefault();if(term.trim()) setSearch(prev => ({query:term.trim(),attempt:prev.attempt+1}));}}>
      <input type="search" aria-label="Search Wikipedia articles" data-autofocus maxLength={128} value={term} disabled={saving} onChange={e=>setTerm(e.target.value)}/>
      <button className="button" disabled={saving || !term.trim()}>Search</button>
    </form>
    {loading && <p role="status">Searching English Wikipedia…</p>}
    {searchError && <p role="alert" className="dialog-error">{searchError} <button className="text-action" onClick={()=>setSearch(prev=>({...prev,attempt:prev.attempt+1}))}>Retry search</button></p>}
    {!loading && !searchError && !matches.length && <p>No matching articles. Try another title or subject.</p>}
    {matches.length > 0 && <div className="wiki-selection-list" role="group" aria-label="Matching articles">
      {matches.map(article => {
        const selected = chosen.some(item=>item.id===article.id);
        return <label key={article.id}><input type="checkbox" aria-label={article.title} checked={selected} disabled={saving || (!selected && chosen.length>=32)} onChange={()=>toggle(article)}/>
          <span>{article.title}</span><small>{article.words.toLocaleString()} words</small></label>;
      })}
    </div>}
    {chosen.length > 0 && <details className="wiki-selection-review"><summary>{chosen.length} selected · {chosen.reduce((total,article)=>total + article.words,0).toLocaleString()} words{chosen.length === 32 && ' · pack limit reached'}</summary>
      {chosen.map(article=><button key={article.id} className="text-action" aria-label={'Remove '+article.title} disabled={saving} onClick={()=>toggle(article)}>{article.title} ×</button>)}
    </details>}
    <label className="field">Pack name<input maxLength={100} value={name} disabled={saving} onChange={e=>setName(e.target.value)}/></label>
    {saving && chosen.length > 1 && <div className="wiki-selection-progress">
      <span role="status">{completed === chosen.length ? 'Building offline search…' : completed+' of '+chosen.length+' articles received'}</span>
      <progress aria-label="Articles received" value={completed} max={chosen.length}/>
    </div>}
    {saveError && <p role="alert" className="dialog-error">{saveError}</p>}
    <div className="dialog-actions"><button className="button" disabled={stopping} onClick={close}>{stopping ? 'Stopping…' : saving ? 'Stop saving' : 'Cancel'}</button>
      <button className="button primary" disabled={saving || !chosen.length || !name.trim()} onClick={()=>void save()}>{saving ? 'Saving articles…' : !chosen.length ? 'Save articles' : 'Save '+chosen.length+(chosen.length === 1 ? ' article' : ' articles')}</button></div>
  </Dialog>;
}
