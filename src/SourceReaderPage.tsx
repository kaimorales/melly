import { useEffect, useMemo, useRef, useState } from 'react';
import { backend } from './backend';
import { Icon } from './icons';
import { findWords } from './reader-search';
import { collapseWhitespace, containsLocation, wikiTarget, type FileReaderPage, type ReaderBlock, type ReaderHit, type ReaderReference, type ReaderTarget, type ReaderWiki } from './reader-types';

interface PassageProps {
  block: ReaderBlock;
  selected?: ReaderReference | null;
  query?: string;
  activeMatch?: number;
  matchCount?: number;
  onSelect(block: ReaderBlock): void;
}

function Highlight({ text, quote, query, activeMatch, matchCount = 0 }: { text: string; quote: string; query?: string; activeMatch?: number; matchCount?: number }) {
  const pattern = query && findWords(query);
  if (pattern) {
    const parts = [];
    let end = 0;
    for (const match of text.matchAll(pattern)) {
      parts.push(text.slice(end, match.index), <mark key={match.index} className="reader-word-match"
        data-reader-match-active={activeMatch === match.index || undefined}>{match[0]}</mark>);
      end = match.index + match[0].length;
      if (parts.length >= 2 * matchCount) break;
    }
    if (parts.length) return <>{parts}{text.slice(end)}</>;
  }
  const at = quote ? text.indexOf(quote) : -1;
  if (at < 0) return <>{text}</>;
  return <>{text.slice(0, at)}<mark>{text.slice(at, at + quote.length)}</mark>{text.slice(at + quote.length)}</>;
}

function Passage({ block, selected, onSelect, query, activeMatch, matchCount }: PassageProps) {
  const active = !!selected && containsLocation(block.locator, selected.locator) && !!selected.quote && collapseWhitespace(block.text).includes(collapseWhitespace(selected.quote));
  return <div className={'reader-passage' + (active ? ' selected' : '')}>
    <p data-reader-locator={block.locator} data-passage-text="" onClick={() => {
      if (window.getSelection()?.isCollapsed !== false) onSelect(block);
    }}><Highlight text={block.text} quote={active ? selected.quote : ''} query={query} activeMatch={activeMatch} matchCount={matchCount} /></p>
    <button type="button" className="reader-pick icon-button" aria-label={'Select passage in ' + block.label}
      title="Select passage" onClick={() => onSelect(block)}><Icon name="more" /></button>
  </div>;
}

// Rotate the selectable baseline around the appropriate corner of PDFKit's
// displayed bounding box. The raster and the selection now share an orientation.
function linePlacement(x: number, y: number, width: number, height: number, angle = 0) {
  const turned = angle === 90 || angle === 270;
  const ascent = (turned ? width : height) * 0.82;
  const originX = angle === 90 || angle === 180 ? x + width : x;
  const originY = angle === 180 || angle === 270 ? y + height : y;
  return {
    transform: `translate(${originX} ${originY}) rotate(${angle})`,
    y: ascent,
    fontSize: turned ? width : height,
    textLength: turned ? height : width,
  };
}

export function FilePageBody({ data, textMode, selection, onSelect }: {
  data: FileReaderPage; textMode: boolean; selection: ReaderReference | null; onSelect(block: ReaderBlock): void;
}) {
  const image = data.image;
  if (image && !textMode) {
    const vbHeight = 1000 * image.height / image.width;
    const locator = 'page:' + data.page;
    const selectionText = collapseWhitespace(selection?.quote || '');
    return <div className="reader-sheet">
      <div className="reader-printed-page" style={{ aspectRatio: image.width + ' / ' + image.height }}>
        <img src={image.dataUrl} width={image.width} height={image.height} alt={'Page ' + data.page + ' of ' + data.title} draggable={false} />
        <svg className="reader-text-layer" viewBox={'0 0 1000 ' + vbHeight} role="group" aria-label="Selectable page text">
          {image.lines.map((line, i) => {
            const text = collapseWhitespace(line.text);
            const active = selection?.locator === locator && !!selectionText && (selectionText.includes(text) || text.includes(selectionText));
            const x = 1000 * line.x, y = vbHeight * line.y, width = 1000 * line.width, height = vbHeight * line.height;
            return <g key={i}>
              {active && <rect className="reader-line-highlight" x={x} y={y} width={width} height={height} />}
              <text {...linePlacement(x, y, width, height, image.rotation)} lengthAdjust="spacingAndGlyphs"
                data-reader-locator={locator} className="reader-pdf-line" onClick={() => {
                  if (window.getSelection()?.isCollapsed !== false) onSelect({ locator, label: 'Page ' + data.page, text: line.text });
                }}>{line.text}</text>
            </g>;
          })}
        </svg>
      </div>
      {!image.lines.length && data.blocks.length > 0 && <p className="reader-caption">Choose Text to select the recognized words on this scanned page.</p>}
      <span className="reader-page-number">{data.page} / {data.pageCount}</span>
    </div>;
  }
  return <article className={'reader-prose ' + (data.format === 'text' ? 'reader-lines' : '')}>
    {data.blocks.length ? data.blocks.map((b, i) => <section key={i} className="reader-text-block">
      {data.format === 'text' && <small>{b.label}</small>}<Passage block={b} selected={selection} onSelect={onSelect} />
    </section>) : <p className="reader-caption">This page has no extracted text.</p>}
  </article>;
}

function OfflineImage({ packId, path, alt }: { packId: string; path: string; alt: string }) {
  const ref = useRef<HTMLElement>(null);
  const [src, setSrc] = useState('');
  const [error, setError] = useState(false);
  useEffect(() => {
    let current = true;
    const element = ref.current;
    if (!element) return;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void backend.invoke<string>('wiki_image', { packId, path }).then(result => {
        if (!current) return;
        if (/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(result)) setSrc(result);
        else setError(true);
      }).catch(() => { if (current) setError(true); });
    }, { rootMargin: '160px' });
    observer.observe(element);
    return () => { current = false; observer.disconnect(); };
  }, [packId, path]);
  return <figure ref={ref} className="reader-wiki-image">
    {src ? <img src={src} alt={alt} loading="lazy" /> : <figcaption>{error ? 'Image unavailable in this pack' : (alt || 'Loading image…')}</figcaption>}
  </figure>;
}

export function WikiPageBody({ article, selection, onSelect, onNavigate, query, hit, hits }: {
  query?: string; hit?: ReaderHit; hits: ReaderHit[];
  article: ReaderWiki; selection: ReaderReference | null; onSelect(block: ReaderBlock): void; onNavigate(source: ReaderTarget): void;
}) {
  const matchCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of hits) {
      const key = JSON.stringify([item.locator, item.paragraph]);
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return counts;
  }, [hits]);
  return <article className="reader-prose reader-wiki">
    {article.sections.map((section, sectionIndex) => <section key={section.id} data-reader-section={section.id}>
      {section.heading && section.heading !== article.title && <h2>{section.heading}</h2>}
      {section.paragraphs.map((text, i) => <Passage key={i} block={{ locator: section.id, label: section.heading || 'Introduction', text }}
        selected={selection} onSelect={onSelect} query={query && matchCounts.has(JSON.stringify([section.id, i])) ? query : undefined}
        matchCount={matchCounts.get(JSON.stringify([section.id, i]))} activeMatch={hit?.locator === section.id && hit.paragraph === i ? hit.matchStart : undefined} />)}
      {section.images?.slice(0, 12).map((img, i) => <OfflineImage key={i} packId={article.packId} path={img.path} alt={img.alt} />)}
      {section.links.length > 0 && <details className="reader-wiki-links">
        <summary>Links in this section <span>{section.links.length}</span></summary>
        <ul>{section.links.map((link, i) => <li key={i}><button type="button" onClick={() =>
          onNavigate(wikiTarget(article.packId, link.path, link.label, link.fragment || ''))}>{link.label || link.path}</button></li>)}</ul>
      </details>}
      {!section.heading && !section.paragraphs.length && !section.links.length && sectionIndex === 0 && <p className="reader-caption">No readable text in this section.</p>}
    </section>)}
    {article.truncated && <p className="reader-caption">This long article has been shortened for the reader.</p>}
  </article>;
}
