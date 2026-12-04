import { useEffect, useRef, useState } from 'react';
import { backend } from './backend';
import type { WikiFigure } from './reader-types';
import './wiki-figures.css';

export function ArchivedFigure({packId, image, originalUrl, onOpenSource, captionInText = false}: {
  packId: string; image: WikiFigure; originalUrl?: string | null; onOpenSource?: () => void; captionInText?: boolean;
}) {
  const frame = useRef<HTMLSpanElement>(null);
  const [src, setSrc] = useState('');
  const [error, setError] = useState('');
  const [creditError, setCreditError] = useState('');
  useEffect(() => {
    let live = true;
    setSrc(''); setError(''); setCreditError('');
    const element = frame.current;
    if (!element) return;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      backend.invoke<string>('wiki_image', {packId, path:image.path}).then(data => {
        if (!live) return;
        if (/^data:image\/(?:png|jpeg|gif|webp|avif);base64,/i.test(data)) setSrc(data);
        else setError('Unsupported archived image.');
      }).catch(() => { if (live) setError('Image unavailable in this pack.'); });
    }, {rootMargin:'160px'});
    observer.observe(element);
    return () => { live = false; observer.disconnect(); };
  }, [packId, image.path]);
  const caption = image.caption || image.alt;
  const attributionUrl = image.creditUrl || originalUrl;
  const credit = [image.author, image.license].filter(Boolean).join(' · ');
  return <span ref={frame} role="figure" aria-label={caption || 'Archived figure'} className="archived-figure">
    {src ? <img src={src} alt={image.alt || caption || 'Archived figure'} loading="lazy" /> : <span>{error || 'Loading figure…'}</span>}
    {caption && !captionInText && <span className="archived-caption">{caption}</span>}
    <span className="archived-credit">{credit && <span>{credit}</span>}
      {attributionUrl && <button type="button" className="text-action" onClick={() => {
        void backend.invoke('open_source', {source:{id:'', kind:'web', title:image.creditUrl ? 'Original file' : 'Original article', url:attributionUrl, chatId:null, messageId:null, snippet:''}}).catch(reason => setCreditError(String(reason)));
      }}>{image.creditUrl ? 'Original file ↗' : 'Original article ↗'}</button>}
      {onOpenSource && <button type="button" className="text-action" onClick={onOpenSource}>Open source passage</button>}
    </span>
    {onOpenSource && !credit && !image.creditUrl && <span className="archived-caption">Credit details unavailable in this pack.</span>}
    {creditError && <span className="dialog-error" role="alert">{creditError}</span>}
  </span>;
}
