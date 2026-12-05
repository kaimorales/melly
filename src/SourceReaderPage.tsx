import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { backend } from './backend';
import { ArchivedFigure } from './ArchivedFigure';
import { Icon } from './icons';
import { findWords } from './reader-search';
import { collapseWhitespace, containsLocation, wikiTarget, type FileReaderPage, type ReaderBlock, type ReaderHit, type ReaderReference, type ReaderTarget, type ReaderWiki, type WikiInlineLink, type WikiFigure } from './reader-types';

interface PassageProps {
  block: ReaderBlock;
  selected?: ReaderReference | null;
  query?: string;
  activeMatch?: number;
  matchCount?: number;
  links?: WikiInlineLink[];
  openLink?(link: WikiInlineLink, label: string): void;
  onSelect(block: ReaderBlock): void;
}

function InlineText({ text, quote, query, activeMatch, matchCount = 0, links, openLink }: {
  text: string; quote: string;
} & Pick<PassageProps, 'query' | 'activeMatch' | 'matchCount' | 'links' | 'openLink'>) {
  const marks: {start: number; end: number; active: boolean}[] = [];
  const pattern = query && findWords(query);
  if (pattern) {
    for (const match of text.matchAll(pattern)) {
      marks.push({start: match.index, end: match.index + match[0].length, active: match.index === activeMatch});
      if (marks.length >= matchCount) break;
    }
  } else if (quote) {
    const at = text.indexOf(quote);
    if (at >= 0) marks.push({start: at, end: at + quote.length, active: false});
  }
  function paint(start: number, end: number): ReactNode {
    if (!marks.length) return text.slice(start, end);
    const content: ReactNode[] = [];
    let cursor = start;
    for (const mark of marks) {
      if (mark.end <= start || mark.start >= end) continue;
      const left = Math.max(start, mark.start), right = Math.min(end, mark.end);
      content.push(text.slice(cursor, left), <mark key={left} className={query ? 'reader-word-match' : undefined}
        data-reader-match-active={mark.active || undefined}>{text.slice(left, right)}</mark>);
      cursor = right;
    }
    content.push(text.slice(cursor, end));
    return content;
  }
  if (!links?.length || !openLink) return <>{paint(0, text.length)}</>;
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const link of links) {
    if (!Number.isInteger(link.start) || !Number.isInteger(link.end) || link.start < cursor || link.start >= link.end || link.end > text.length) continue;
    parts.push(paint(cursor, link.start), <a key={link.start} className="reader-inline-link" href={'#' + encodeURIComponent(link.path)} onClick={event => {
      event.preventDefault();
      event.stopPropagation();
      if (window.getSelection()?.isCollapsed !== false) openLink(link, text.slice(link.start, link.end));
    }}>{paint(link.start, link.end)}</a>);
    cursor = link.end;
  }
  return <>{parts}{paint(cursor, text.length)}</>;
}

function Passage({ block, selected, onSelect, query, activeMatch, matchCount, links, openLink }: PassageProps) {
  const active = !!selected && containsLocation(block.locator, selected.locator) && !!selected.quote && collapseWhitespace(block.text).includes(collapseWhitespace(selected.quote));
  return <div className={'reader-passage' + (active ? ' selected' : '')}>
    <p data-reader-locator={block.locator} data-passage-text="" onClick={() => {
      if (window.getSelection()?.isCollapsed !== false) onSelect(block);
    }}><InlineText text={block.text} quote={active ? selected.quote : ''} query={query} activeMatch={activeMatch} matchCount={matchCount} links={links} openLink={openLink} /></p>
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

export function FilePageBody({ data, textMode, selection, onSelect, imageAlt }: {
  imageAlt?: string;
  data: FileReaderPage; textMode: boolean; selection: ReaderReference | null; onSelect(block: ReaderBlock): void;
}) {
  const image = data.image;
  if (image && !textMode) {
    const vbHeight = 1000 * image.height / image.width;
    const locator = 'page:' + data.page;
    const selectionText = collapseWhitespace(selection?.quote || '');
    return <div className="reader-sheet">
      <div className="reader-printed-page" style={{ aspectRatio: image.width + ' / ' + image.height }}>
        <img src={image.dataUrl} width={image.width} height={image.height} alt={imageAlt || 'Page ' + data.page + ' of ' + data.title} draggable={false} />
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

export function WikiPageBody({ article, selection, onSelect, onNavigate, choosingPassage, query, hit, hits }: {
  choosingPassage: boolean;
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
  const inlineSections = useMemo(() => article.sections.map(section => {
    const paragraphs = new Map<number, WikiInlineLink[]>();
    const linked = new Set<string>();
    for (const link of section.inlineLinks || []) {
      const links = paragraphs.get(link.paragraph) || [];
      links.push(link); paragraphs.set(link.paragraph, links);
      linked.add(JSON.stringify([link.path, link.fragment || '']));
    }
    const remaining = section.links.filter(link => !linked.has(JSON.stringify([link.path, link.fragment || ''])));
    const figures = new Map<number, WikiFigure[]>();
    for (const image of section.images || []) {
      const at = image.afterParagraph ?? section.paragraphs.length;
      const group = figures.get(at) || [];
      group.push(image); figures.set(at, group);
    }
    return {paragraphs, remaining, figures};
  }), [article]);
  return <article className="reader-prose reader-wiki">
    {article.sections.map((section, sectionIndex) => {
      const { paragraphs, remaining, figures } = inlineSections[sectionIndex];
      const figuresAt = (position: number) => figures.get(position)?.map((image, index) =>
        <ArchivedFigure key={index} packId={article.packId} image={image} originalUrl={article.originalUrl}
          captionInText={!!image.caption && section.paragraphs[position] === image.caption} />);
      return <section key={section.id} data-reader-section={section.id}>
      {section.heading && section.heading !== article.title && <h2>{section.heading}</h2>}
      {section.paragraphs.map((text, i) => {
        const count = matchCounts.get(JSON.stringify([section.id, i]));
        return <Fragment key={i}>{figuresAt(i)}<Passage block={{ locator: section.id, label: section.heading || 'Introduction', text }}
          selected={selection} onSelect={onSelect} query={count ? query : undefined} matchCount={count}
          activeMatch={hit?.locator === section.id && hit.paragraph === i ? hit.matchStart : undefined}
          links={choosingPassage ? undefined : paragraphs.get(i)} openLink={(link, label) => onNavigate(wikiTarget(article.packId, link.path, label, link.fragment || ''))} /></Fragment>;
      })}
      {figuresAt(section.paragraphs.length)}
      {remaining.length > 0 && <details className="reader-wiki-links">
        <summary>Links in this section <span>{remaining.length}</span></summary>
        <ul>{remaining.map((link, i) => <li key={i}><button type="button" onClick={() =>
          onNavigate(wikiTarget(article.packId, link.path, link.label, link.fragment || ''))}>{link.label || link.path}</button></li>)}</ul>
      </details>}
      {!section.heading && !section.paragraphs.length && !section.links.length && !section.images?.length && sectionIndex === 0 && <p className="reader-caption">No readable text in this section.</p>}
    </section>;})}
    {article.truncated && <p className="reader-caption">This long article has been shortened for the reader.</p>}
    {article.originalUrl && <ArticleCredit key={article.originalUrl} url={article.originalUrl}/>}
  </article>;
}

function ArticleCredit({url}: {url:string}) {
  const [error,setError] = useState('');
  const selectedRevision = /^https:\/\/en\.wikipedia\.org\/wiki\/[^?]+\?oldid=\d+$/.test(url);
  const open = (target:string, title:string) => {
    setError('');
    void backend.invoke('open_source',{source:{id:'',kind:'web',title,url:target,chatId:null,messageId:null,snippet:''}}).catch(reason=>setError(String(reason)));
  };
  return <footer className="reader-article-credit">
    {selectedRevision && <span>Text adapted from English Wikipedia contributors.</span>}
    <button className="text-action" onClick={()=>open(url,'Original Wikipedia article')}>Original article ↗</button>
    {selectedRevision && <button className="text-action" onClick={()=>open('https://creativecommons.org/licenses/by-sa/4.0/','Text license')}>CC BY-SA 4.0 ↗</button>}
    {error && <span role="alert">{error}</span>}
  </footer>;
}
