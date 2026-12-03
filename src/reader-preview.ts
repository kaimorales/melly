// Browser preview fixture. The native reader always verifies real project bytes in Rust.
import { collapseWhitespace, type FileReaderPage, type PdfPageImage, type ReaderBlock, type ReaderPosition, type ReaderReference } from './reader-types';

const paperId = 'demo-orbit-paper';
const journalId = 'demo-field-notes';
const paperPages = [
  ['Observing the lunar surface', 'We sketched the Moon on three clear nights, using Tycho as a landmark. Each sketch recorded the crater and the changing boundary between sunlight and darkness.'],
  ['What stayed in view', 'Tycho appeared in roughly the same region of the disk in all three sketches. The boundary between daylight and darkness shifted from one sketch to the next.'],
];
const journal = [
  { locator: 'lines:2-3', label: 'Lines 2–3', text: 'Set the telescope by the back step. I used the same eyepiece for both sketches.' },
  { locator: 'lines:5-7', label: 'Lines 5–7', text: 'I could pick out Tycho in the same place both nights. The shadow beside it looked different.' },
];
const positions = new Map<string, ReaderPosition>();

export function readerPreviewFiles(folderId: string) {
  return [
    { id: paperId, folderId, name: 'Tracking lunar craters.pdf', bytes: 24300, revision: 'preview-paper', linkedPath: null },
    { id: journalId, folderId, name: 'field-notes.md', bytes: 216, revision: 'preview-journal', linkedPath: 'field-notes.md' },
  ];
}
export function readerPreviewPassages(): ReaderReference[] {
  return [
    ...paperPages.map((p, i) => ({kind: 'file' as const, id: paperId, title: 'Tracking lunar craters.pdf', locator: 'page:' + (i + 1), quote: p[1]})),
    ...journal.map(b => ({kind: 'file' as const, id: journalId, title: 'field-notes.md', locator: b.locator, quote: b.text})),
  ];
}

function paperPreviewImage(page: number): PdfPageImage {
  const width = 640, height = 820;
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const c = canvas.getContext('2d');
  if (!c) throw new Error('The sample page could not be rendered.');
  c.fillStyle = '#fff'; c.fillRect(0, 0, width, height); c.fillStyle = '#222';
  c.font = '27px Georgia, serif'; c.fillText('Tracking lunar craters', 56, 78);
  c.font = '16px Georgia, serif'; c.fillText('Example observation paper', 56, 111);
  const [heading, body] = paperPages[page - 1];
  c.font = 'bold 18px Georgia, serif'; c.fillText(heading, 56, 175);
  c.font = '17px Georgia, serif';
  const lines: PdfPageImage['lines'] = [];
  let line = '', y = 211;
  const writeLine = () => {
    c.fillText(line, 56, y);
    lines.push({text: line, x: 56 / width, y: (y - 15) / height, width: c.measureText(line).width / width, height: 20 / height});
    line = ''; y += 25;
  };
  for (const word of body.split(' ')) {
    if (line && c.measureText(line + ' ' + word).width > width - 112) writeLine();
    line += (line ? ' ' : '') + word;
  }
  if (line) writeLine();
  c.textAlign = 'center'; c.fillText(String(page), width / 2, height - 42);
  return {width, height, lines, dataUrl: canvas.toDataURL('image/jpeg', .85)};
}

export function readerPreview(command: string, args: Record<string, unknown> = {}): unknown {
  const key = JSON.stringify([args.projectId, args.kind, args.sourceId]);
  if (command === 'reader_progress') return positions.get(key) || null;
  if (command === 'set_reader_progress') {
    positions.set(key, {page: Number(args.page) || 1, locator: String(args.locator || '')}); return null;
  }
  const fileId = args.fileId;
  if (fileId !== journalId && fileId !== paperId) throw new Error('This sample source is unavailable.');
  const isPaper = fileId === paperId;
  const requested = Number(args.page || /^page:(\d+)$/.exec(String(args.locator))?.[1] || 1);
  const blocksFor = (p: number): ReaderBlock[] => isPaper
    ? [{ locator: 'page:' + p, label: 'Page ' + p, text: paperPages[p - 1][1] }] : journal;
  if (command === 'reader_find') {
    return readerPreviewPassages().filter(b => b.id === fileId && collapseWhitespace(b.quote).toLowerCase().includes(collapseWhitespace(String(args.query || '')).toLowerCase()))
      .map(b => ({ page: isPaper ? Number(b.locator.slice(5)) : 1, locator: b.locator, label: b.locator, quote: b.quote, snippet: b.quote }));
  }
  if (command !== 'reader_file_page') throw new Error('Unknown reader action.');
  if (!Number.isInteger(requested) || requested < 1 || requested > (isPaper ? paperPages.length : 1)) throw new Error('This page is unavailable.');
  const quote = collapseWhitespace(String(args.quote || ''));
  const b = blocksFor(requested);
  return {
    title: isPaper ? 'Tracking lunar craters.pdf' : 'field-notes.md', format: isPaper ? 'pdf' : 'text', page: requested,
    pageCount: isPaper ? paperPages.length : 1, blocks: b, image: isPaper ? paperPreviewImage(requested) : null,
    anchorMissing: !!quote && !b.some(block => collapseWhitespace(block.text).includes(quote)),
  } satisfies FileReaderPage;
}
