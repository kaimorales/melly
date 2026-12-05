import {useEffect, useState} from 'react';
import {Icon} from './icons';
import type {FileReaderPage, ReaderWiki} from './reader-types';

export function ReaderPagination({data, go}: {data: FileReaderPage; go(page:number):void}) {
  const [draft,setDraft]=useState(String(data.page));
  useEffect(()=>setDraft(String(data.page)),[data.page]);
  const commit=()=>{
    const wanted=Number(draft);
    if (Number.isInteger(wanted) && wanted >= 1 && wanted <= data.pageCount && wanted!==data.page) go(wanted);
    else setDraft(String(data.page));
  };
  return <div className="reader-pagination">
    <button className="icon-button" aria-label="Previous page" disabled={data.page <= 1} onClick={() => go(data.page - 1)}><Icon name="chevron" /></button>
    <label>{data.format==='slides'?'Slide':data.format==='pdf'?'Page':'Part'} <input aria-label={data.format==='slides'?'Go to slide':data.format==='pdf'?'Go to page':'Go to part'} type="number" inputMode="numeric"
      min={1} max={data.pageCount} value={draft} onChange={e=>setDraft(e.target.value)} onBlur={commit}
      onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();e.currentTarget.blur();} else if(e.key==='Escape'){setDraft(String(data.page));}}} />
      <span>of {data.pageCount}</span></label>
    <button className="icon-button" aria-label="Next page" disabled={data.page >= data.pageCount} onClick={() => go(data.page + 1)}><Icon name="chevron" /></button>
  </div>;
}

export function ArticleContents({article,go}:{article:ReaderWiki; go(locator:string):void}) {
  const sections=article.sections.filter(section=>section.heading);
  if(sections.length<2) return null;
  return <details className="reader-contents"><summary>Contents</summary><ol>
    {sections.map(section=><li key={section.id}><button type="button" onClick={e=>{
      e.currentTarget.closest('details')?.removeAttribute('open');go(section.id);
    }}>{section.heading}</button></li>)}
  </ol></details>;
}
