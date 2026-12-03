export type ReaderReference = {
  kind: 'file' | 'wiki';
  id: string;
  locator: string;
  title: string;
  quote: string;
};

export type ReaderTarget = Pick<ReaderReference, 'kind' | 'id'> & Partial<Pick<ReaderReference, 'locator' | 'title' | 'quote'>>;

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
  lines: { text: string; x: number; y: number; width: number; height: number }[];
}
export interface FileReaderPage {
  title: string;
  format: 'pdf' | 'text' | 'ocr';
  page: number;
  pageCount: number;
  blocks: ReaderBlock[];
  image: PdfPageImage | null;
  anchorMissing: boolean;
}
export interface WikiLink { label: string; path: string; fragment?: string | null }
export interface WikiSection {
  id: string; heading: string; paragraphs: string[];
  links: WikiLink[];
  images?: {path: string; alt: string}[];
}
export interface ReaderWiki { packId: string; path: string; title: string; sections: WikiSection[]; truncated?: boolean }
export interface ReaderHit { page: number; locator: string; label: string; quote: string; snippet: string }
export interface ReaderPosition { page: number; locator: string }
export const collapseWhitespace = (text: string) => text.trim().replace(/\s+/gu, ' ');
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
  const quote = selection.toString().trim();
  if (!quote || new TextEncoder().encode(quote).length > 8192) return null;
  let locator = start.getAttribute('data-reader-locator') || '';
  const last = end.getAttribute('data-reader-locator') || '';
  if (locator !== last) {
    const left = /^lines:(\d+)-\d+$/.exec(locator), right = /^lines:\d+-(\d+)$/.exec(last);
    if (!left || !right) return null;
    locator = 'lines:' + left[1] + '-' + right[1];
  }
  return {quote, locator};
}
