import { useCallback, useEffect, useRef, useState } from 'react';
import { onStudyChanged, study } from './study-api';
import type { AnnotationRegion, NoteMarks, StudySource } from './study-types';
import { locationLabel, type FileReaderPage, type ReaderWiki } from './reader-types';

interface Props {
  projectId:string;
  kind:StudySource['kind'];
  sourceId:string;
  title:string;
  file:FileReaderPage|null;
  article:ReaderWiki|null;
  onOpen:(id:string,source:StudySource)=>void;
}

function visibleRegion(file:FileReaderPage|null,article:ReaderWiki|null):AnnotationRegion|null {
  if (article) return {kind:'article'};
  if (!file) return null;
  if (file.format==='pdf') return {kind:'page',page:file.page};
  const ranges=file.blocks.map(b=>/^lines:(\d+)-(\d+)$/.exec(b.locator)).filter(r=>r!==null);
  if (!ranges.length) return null;
  return {kind:'lines',first: Math.min(...ranges.map(r=>Number(r[1]))),last:Math.max(...ranges.map(r=>Number(r[2])))};
}

export function ReaderAnnotations(props:Props) {
  const region=visibleRegion(props.file,props.article);
  if (!region) return null;
  return <SavedPassages key={JSON.stringify([props.projectId,props.kind,props.sourceId,region])} {...props} region={region}/>;
}

function SavedPassages({projectId,kind,sourceId,title,article,onOpen,region}: Props & {region:AnnotationRegion}) {
  const [marks,setMarks]=useState<NoteMarks|null>(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const current=useRef(0);
  const pending=useRef(false);
  // The parent keys this component by its document and region. Selection changes only repaint the reader.
  const scope=useRef(region);
  const refresh=useCallback((offset=0) => {
    if (offset && pending.current) return;
    const request=++current.current;
    pending.current=true; setBusy(true); setError('');
    if (!offset) setMarks(null);
    void study.annotations(projectId,kind,sourceId,scope.current,offset).then(page => {
      if (request===current.current) setMarks(prev=>({items:offset?[...(prev?.items ?? []),...page.items]:page.items,next:page.next}));
    }).catch(reason=>{if(request===current.current)setError(String(reason));})
      .finally(()=>{if(request===current.current){pending.current=false;setBusy(false);}});
  },[projectId,kind,sourceId]);
  useEffect(()=>{
    refresh();
    const off=onStudyChanged(projectId,()=>refresh());
    return ()=>{++current.current;off();};
  },[projectId,refresh]);
  if (!error && !marks?.items.length) return null;
  const heading=kind==='wiki' ? 'Notes on this article' : 'Notes on this page';
  return <details className="reader-marks">
    <summary>{heading}{marks ? ' · '+marks.items.length+(marks.next!==null?' +':'') : ''}</summary>
    <div className="reader-mark-list">
      {error && <p role="alert">{error} <button className="text-action" onClick={()=>refresh()}>Try again</button></p>}
      {marks?.items.map(mark=>{
        const label=article?.sections.find(s=>s.id===mark.locator)?.heading || locationLabel(mark.locator);
        return <button className="reader-mark" key={JSON.stringify([mark.noteId,mark.locator,mark.quote])}
          onClick={()=>onOpen(mark.noteId,{kind,id:sourceId,title,locator:mark.locator,quote:mark.quote})}>
          <strong>{mark.label}</strong><small>{label} · {mark.quote}</small>
        </button>;
      })}
      {marks?.next!=null && <button className="text-action" disabled={busy} onClick={()=>refresh(marks.next!)}>{busy?'Loading…':'Show more'}</button>}
    </div>
  </details>;
}
