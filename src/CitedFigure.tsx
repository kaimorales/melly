import { useEffect, useRef, useState } from 'react';
import { ArchivedFigure } from './ArchivedFigure';
import { backend } from './backend';
import { wikiAddress, type WikiFigure } from './reader-types';
import type { Source } from './types';

export function CitedFigure({source, number, onSource}: {source: Source; number: number; onSource(source: Source): void}) {
  const location = source.reading;
  const [figure, setFigure] = useState<{packId:string; image:WikiFigure; originalUrl?:string | null} | null>(null);
  const [failed, setFailed] = useState(false);
  const host = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let live = true;
    setFailed(false); setFigure(null);
    if (!location || location.kind !== 'wiki' || !host.current) return;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void (async () => {
        const address = wikiAddress(location.id);
        const result = await backend.invoke<{image:WikiFigure; originalUrl:string | null}>('wiki_figure', {...address, section:location.locator, number});
        if (live) setFigure({packId:address.packId, ...result});
      })().catch(() => { if (live) setFailed(true); });
    }, {rootMargin:'160px'});
    observer.observe(host.current);
    return () => { live = false; observer.disconnect(); };
  }, [location?.kind, location?.id, location?.locator, number]);
  return <span ref={host}>{figure ? <ArchivedFigure {...figure} onOpenSource={() => onSource(source)} /> :
    <span className="archived-caption">{failed ? 'Figure unavailable in this edition. ' : 'Loading archived figure… '}
      {failed && <button className="text-action" onClick={() => onSource(source)}>Open source passage</button>}</span>}</span>;
}

export function resolveFigure(uri: string | undefined, sources: Source[]) {
  const match = /^melly-figure:(read:[a-f0-9]{24})\/(\d{1,2})$/.exec(uri || '');
  if (!match) return;
  const number = Number(match[2]);
  const source = sources.find(item => item.id === match[1] && item.reading?.kind === 'wiki' && item.figures?.some(f => f.number === number));
  if (source) return {source, number};
}
