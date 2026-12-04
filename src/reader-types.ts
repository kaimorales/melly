export type { LearningSource as ReaderReference, LearningTarget as ReaderTarget } from './learning-source';
import type { LearningTarget as ReaderTarget } from './learning-source';

/** Article paths can contain punctuation and Unicode. Preserve both halves without a delimiter convention. */
export function wikiTarget(packId: string, path: string, title: string, locator = ''): ReaderTarget {
  return { kind: 'wiki', id: JSON.stringify([packId, path]), title, locator };
}

export function wikiAddress(id: string): { packId: string; path: string } {
  let address: unknown;
  try { address = JSON.parse(id); } catch { /* Report the same error for all invalid addresses. */ }
  if (!Array.isArray(address) || address.length !== 2 || !address.every(value => typeof value === 'string' && value.length > 0)) {
    throw new Error('This offline article address is incomplete. Open the article from its pack again.');
  }
  return { packId: address[0], path: address[1] };
}

export interface ReaderBlock { locator: string; label: string; text: string }
export interface PdfPageImage {
  dataUrl: string;
  width: number;
  height: number;
  rotation?: number;
  lines: { text: string; x: number; y: number; width: number; height: number }[];
}
export interface FileReaderPage {
  title: string;
  format: 'pdf' | 'text' | 'ocr' | 'slides';
  page: number;
  pageCount: number;
  blocks: ReaderBlock[];
  image: PdfPageImage | null;
  anchorMissing: boolean;
  resolvedLocator?: string | null;
}
export interface WikiLink { label: string; path: string; fragment?: string | null }
export interface WikiInlineLink { paragraph: number; start: number; end: number; path: string; fragment?: string | null }
export interface WikiFigure {
  path: string;
  alt: string;
  caption?: string;
  author?: string;
  license?: string;
  creditUrl?: string | null;
  afterParagraph?: number;
}
export interface WikiSection {
  id: string; heading: string; paragraphs: string[];
  links: WikiLink[];
  inlineLinks?: WikiInlineLink[];
  images?: WikiFigure[];
}
export interface ReaderWiki { packId: string; path: string; title: string; sections: WikiSection[]; originalUrl?: string | null; truncated?: boolean }
export interface ReaderHit { page: number; locator: string; label: string; quote: string; snippet: string; paragraph?: number; matchStart?: number }
export interface ReaderPosition { page: number; locator: string }
export const collapseWhitespace = (text: string) => text.trim().replace(/\s+/gu, ' ');
export function containsLocation(outer: string, inner: string): boolean {
  if (outer === inner) return true;
  const pattern = /^lines:(\d+)-(\d+)$/;
  const a = pattern.exec(outer), b = pattern.exec(inner);
  return !!a && !!b && Number(a[1]) <= Number(b[1]) && Number(a[2]) >= Number(b[2]);
}
export function locationLabel(locator: string): string {
  const page = /^page:(\d+)$/.exec(locator);
  if (page) return 'Page ' + page[1];
  const lines = /^lines:(\d+)-(\d+)$/.exec(locator);
  if (lines) return lines[1] === lines[2] ? 'Line ' + lines[1] : 'Lines ' + lines[1] + '–' + lines[2];
  return locator;
}

function locate(node: Node | null): Element | null {
  return (node instanceof Element ? node : node?.parentElement)?.closest('[data-reader-locator]') ?? null;
}

/** Use the document's real text selection, including keyboard selections across adjacent lines. */
export function selectedPassage(container: HTMLElement): {quote: string; locator: string} | null {
  const selection = window.getSelection();
  if (!selection || !selection.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  const start = locate(range.startContainer), end = locate(range.endContainer);
  if (!start || !end || !container.contains(start) || !container.contains(end)) return null;
  let locator = start.getAttribute('data-reader-locator') || '';
  const last = end.getAttribute('data-reader-locator') || '';
  const left = /^lines:(\d+)-\d+$/.exec(locator), right = /^lines:(\d+)-\d+$/.exec(last);
  if (locator !== last && (!left || !right)) return null;
  // Between two paragraphs the DOM can contain line numbers, menus or other
  // controls. Read only the selected source nodes; preserve breaks in PDF text.
  const elements = start === end ? [start] : [...container.querySelectorAll('[data-reader-locator]')].filter(node => range.intersectsNode(node));
  const clips = elements.map(node => {
    const clip = document.createRange();
    clip.selectNodeContents(node);
    if (node === start) clip.setStart(range.startContainer, range.startOffset);
    if (node === end) clip.setEnd(range.endContainer, range.endOffset);
    return clip.toString();
  });
  const quote = clips.reduce((text, clip, i) => {
    if (!i) return clip;
    const previousEnd = /^lines:\d+-(\d+)$/.exec(elements[i - 1].getAttribute('data-reader-locator') || '');
    const nextStart = /^lines:(\d+)-\d+$/.exec(elements[i].getAttribute('data-reader-locator') || '');
    const samePhysicalLine = previousEnd && nextStart && previousEnd[1] === nextStart[1];
    return text + (samePhysicalLine ? '' : '\n') + clip;
  }, '').trim();
  if (!quote || new TextEncoder().encode(quote).length > 8192) return null;
  if (left && right) {
    const before = document.createRange();
    before.selectNodeContents(start);
    before.setEnd(range.startContainer, range.startOffset);
    const firstLine = Number(left[1]) + (before.toString() + (clips[0].match(/^\s*/u)?.[0] || '')).split('\n').length - 1;
    const through = document.createRange();
    through.selectNodeContents(end);
    through.setEnd(range.endContainer, range.endOffset);
    const lastLine = Number(right[1]) + through.toString().trimEnd().split('\n').length - 1;
    locator = 'lines:' + firstLine + '-' + Math.max(firstLine, lastLine);
  }
  return {quote, locator};
}
