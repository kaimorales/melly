// In-memory files for the explicitly synthetic browser preview.
import type { ProjectFile } from './ProjectFiles';
import type { LearningSource } from './learning-source';
import type { FileReaderPage } from './reader-types';

const transcripts = new Map<string, { file: ProjectFile; passages: LearningSource[] }>();
export function saveTranscriptPreview(folderId: string, title: string, text: string) {
  const id = crypto.randomUUID();
  const name = (title.trim() || 'Lecture transcript').replace(/\.txt$/, '') + '.txt';
  const file = { id, folderId, name, bytes: new TextEncoder().encode(text).length, revision: id, linkedPath: null };
  const passages = text.split(/\r?\n/).map((quote, i) => ({
    kind: 'file' as const, id, title: name, locator: `lines:${i + 1}-${i + 1}`, quote,
  })).filter(s => s.quote.trim());
  transcripts.set(id, { file, passages });
  return file;
}
export function projectTranscripts(folderId: string) {
  return [...transcripts.values()].filter(t => t.file.folderId === folderId);
}
export function clearTranscriptPreview(folderId: string) {
  for (const { file } of projectTranscripts(folderId)) transcripts.delete(file.id);
}
export function readTranscriptPreview(command: string, args: Record<string, unknown>) {
  const transcript = transcripts.get(String(args.fileId));
  if (!transcript) return;
  if (transcript.file.folderId !== args.projectId) throw new Error('This transcript belongs to another project.');
  const { passages, file } = transcript;
  const locate = (s: LearningSource) => 'Line ' + s.locator.split(':')[1].split('-')[0];
  if (command === 'reader_find') return passages.filter(s => s.quote.toLowerCase().includes(String(args.query).toLowerCase())).slice(0,40)
    .map(s => ({page:1, locator:s.locator, label:locate(s), quote:s.quote, snippet:s.quote}));
  return { title:file.name, format:'text', page:1, pageCount:1, image:null,
    blocks:passages.map(s => ({locator:s.locator,label:locate(s),text:s.quote})),
    anchorMissing: !!args.quote && !passages.some(s => s.quote.includes(String(args.quote))),
  } satisfies FileReaderPage;
}
