import { useEffect, useId, useRef, useState } from 'react';
import { backend } from './backend';
import { Icon } from './icons';
import { wikiEditionName, wikiSize, type WikiCatalogEntry, type WikiPack, type WikiProgress } from './wiki-types';

export function WikiSubjectDetail({title, editions, resume, packs, active, onDownload, onBrowse}: {
  title: string;
  editions: WikiCatalogEntry[];
  resume?: WikiCatalogEntry;
  packs: WikiPack[];
  active: WikiProgress[];
  onDownload(id: string): void;
  onBrowse(id: string, edition: WikiCatalogEntry): void;
}) {
  const [chosen, setChosen] = useState(resume?.id);
  const action = useRef<HTMLButtonElement>(null);
  const selected = editions.find(entry => entry.id === chosen)
    || editions.find(entry => active.some(job => job.id === entry.id))
    || editions.find(entry => packs.some(pack => pack.id === entry.id))
    || editions.find(entry => entry.edition === 'nopic') || editions[0];
  const job = active.find(item => item.id === selected.id);
  const installed = packs.some(item => item.id === selected.id);
  useEffect(() => { if (resume?.id === selected.id && installed) action.current?.focus(); }, [resume?.id, selected.id, installed]);
  let downloadLabel = selected.bytes ? 'Download ' + wikiSize(selected.bytes) : 'Download edition';
  if (job) downloadLabel = job.phase === 'paused' ? 'Resume download' : 'In progress';
  return <>
    {selected.description && <p className="wiki-subject-description">{selected.description}</p>}
    <fieldset className="wiki-subject-formats"><legend>Download options</legend>
      {editions.map(item => <label className="wiki-format-option" key={item.id}>
        <input type="radio" name={'edition-' + editions[0].id} checked={item.id === selected.id}
          aria-describedby={item.edition === 'nopic' ? 'wiki-images-' + item.id : undefined}
          aria-label={wikiEditionName(item.edition) + ' · ' + wikiSize(item.bytes)} onChange={() => setChosen(item.id)} />
        <span><strong>{wikiEditionName(item.edition)}</strong><small>{wikiSize(item.bytes)}
          {item.edition === 'nopic' && <> · <span id={'wiki-images-' + item.id}>No images</span></>}</small></span>
      </label>)}
    </fieldset>
    <p className="wiki-subject-metadata">{[selected.articleCount != null && selected.articleCount.toLocaleString() + ' archive entries',
      selected.date && 'Published ' + selected.date.split('T')[0]].filter(Boolean).join(' · ')}</p>
    <div className="wiki-subject-actions">
      {installed ? <button className="button primary" ref={action} onClick={() => onBrowse(selected.id, selected)}>Browse</button>
        : <button className="button primary" ref={action} disabled={!!job && job.phase !== 'paused'} onClick={() => onDownload(selected.id)}>
          {downloadLabel}</button>}
      <EditionPreview key={selected.id} edition={selected} title={title}/>
    </div>
  </>;
}

function EditionPreview({edition, title}: {edition: WikiCatalogEntry; title: string}) {
  const panel = useId();
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [titles, setTitles] = useState<string[] | null>(null);
  const [error, setError] = useState('');
  const [linkError, setLinkError] = useState('');
  useEffect(() => {
    if (!attempt) return;
    let live = true;
    backend.invoke<string[]>('wiki_pack_examples', {id: edition.id}).then(items => {
      if (live) setTitles(items);
    }).catch(reason => { if (live) setError(String(reason)); });
    return () => { live = false; };
  }, [attempt, edition.id]);
  return <>
    <button className="button" aria-expanded={open} aria-controls={open ? panel : undefined} onClick={() => {
      setOpen(!open);
      if (!attempt) setAttempt(1);
    }}>{open ? 'Hide sample articles' : 'Show sample articles'}</button>
    {edition.previewUrl && <a className="button" href={edition.previewUrl} onClick={event => {
      event.preventDefault();
      setLinkError('');
      void backend.invoke('open_source', {source:{id:'',kind:'web',title,url:edition.previewUrl,chatId:null,messageId:null,snippet:''}})
        .catch(reason => setLinkError(String(reason)));
    }}>Preview articles online<Icon name="external"/></a>}
    {linkError && <p className="wiki-error" role="alert">{linkError}</p>}
    {open && <section className="wiki-samples" id={panel} aria-label="Sample articles">
      {error ? <p className="wiki-error" role="alert">{error} <button className="button" onClick={() => {
        setError(''); setAttempt(value => value + 1);
      }}>Retry samples</button></p>
        : titles === null ? <p className="wiki-muted" role="status">Looking up article titles…</p>
        : titles.length ? <ul>{titles.map(item => <li key={item}>{item}</li>)}</ul>
        : <p className="wiki-muted">No sample titles are available for this edition.</p>}
    </section>}
  </>;
}
