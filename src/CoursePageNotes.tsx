import { useEffect, useState } from 'react';
import { backend } from './backend';
import { Icon } from './icons';
import type { FileReaderPage } from './reader-types';
import {
  describeLocation,
  type AnnotationRegion,
  type NoteMark,
  type NoteMarks,
  type StudyNote,
  type StudySource,
} from './study-types';

interface Props {
  projectId: string;
  fileId: string;
  title: string;
  page: FileReaderPage;
  selection: StudySource | null;
}
function pageRegion(page: FileReaderPage): AnnotationRegion | null {
  if (page.format === 'pdf' || page.format === 'slides') return { kind: 'page', page: page.page };
  const ranges = page.blocks.map((b) => /^lines:(\d+)-(\d+)$/.exec(b.locator)).filter((r) => r !== null);
  return ranges.length
    ? { kind: 'lines', first: Number(ranges[0][1]), last: Number(ranges[ranges.length - 1][2]) }
    : null;
}
interface Draft {
  id: string;
  version: number | null;
  body: string;
  source: StudySource;
}

export function CoursePageNotes({ projectId, fileId, title, page, selection }: Props) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [items, setItems] = useState<NoteMark[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState('');
  const [revision, setRevision] = useState(0);
  const region = pageRegion(page);
  const scope = { projectId, fileId };
  useEffect(() => {
    let current = true;
    const region = pageRegion(page);
    if (region)
      void backend
        .invoke<NoteMarks>('course_reader_notes', { projectId, fileId, region, offset: 0 })
        .then((v) => {
          if (current) {
            setItems(v.items);
            setNext(v.next);
          }
        })
        .catch((e) => {
          if (current) setError(String(e));
        });
    return () => {
      current = false;
    };
  }, [projectId, fileId, page, revision]);

  const first = page.blocks[0];
  const anchor: StudySource | null =
    selection ||
    (region?.kind === 'page'
      ? { kind: 'file', id: fileId, title, locator: 'page:' + page.page, quote: '' }
      : first
        ? {
            kind: 'file',
            id: fileId,
            title,
            locator: first.locator,
            quote: Array.from(first.text.trim()).slice(0, 180).join(''),
          }
        : null);
  if (!region) return null;

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError('');
    setSaved('');
    try {
      await fn();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const edit = (mark: NoteMark) =>
    run(async () => {
      const note = await backend.invoke<StudyNote>('course_reader_note', { ...scope, noteId: mark.noteId });
      setDraft({
        id: note.id,
        version: note.version,
        body: note.body,
        source: { kind: 'file', id: fileId, title, locator: mark.locator, quote: mark.quote },
      });
    });
  return (
    <section className="course-page-notes" aria-label="Notes on this page">
      {!draft && (
        <button
          className="button"
          disabled={!anchor || busy}
          onClick={() => {
            if (anchor) {
              setError('');
              setSaved('');
              setDraft({ id: crypto.randomUUID(), version: null, body: '', source: anchor });
            }
          }}
        >
          <Icon name="edit" />
          Add note
        </button>
      )}
      {draft && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!draft.body.trim() || busy) return;
            void run(async () => {
              await backend.invoke('course_save_reader_note', {
                ...scope,
                input: {
                  id: draft.id,
                  version: draft.version,
                  locator: draft.source.locator,
                  quote: draft.source.quote,
                  body: draft.body,
                },
              });
              setDraft(null);
              setSaved('Note saved on this Mac.');
              setRevision((n) => n + 1);
            });
          }}
        >
          <label>
            Note · {describeLocation(draft.source)}
            {draft.source.quote && <span className="course-note-quote">{draft.source.quote}</span>}
            <textarea
              autoFocus
              maxLength={4000}
              rows={3}
              value={draft.body}
              onChange={(e) => setDraft({ ...draft, body: e.target.value })}
            />
          </label>
          <div className="course-material-actions">
            <button className="button primary" disabled={busy || !draft.body.trim()}>
              Save note
            </button>
            <button className="button" type="button" disabled={busy} onClick={() => setDraft(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {items.length > 0 && (
        <details>
          <summary>
            Notes on this page · {items.length}
            {next !== null ? '+' : ''}
          </summary>
          <ul>
            {items.map((m) => (
              <li key={JSON.stringify([m.noteId, m.locator, m.quote])}>
                <button
                  className="course-saved-note"
                  type="button"
                  disabled={busy || !!draft}
                  onClick={() => void edit(m)}
                >
                  {m.label}
                </button>
              </li>
            ))}
          </ul>
          {next !== null && (
            <button
              className="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const more = await backend.invoke<NoteMarks>('course_reader_notes', {
                    ...scope,
                    region,
                    offset: next,
                  });
                  setItems((old) => [...old, ...more.items]);
                  setNext(more.next);
                })
              }
            >
              Show more notes
            </button>
          )}
        </details>
      )}
      {saved && <small role="status">{saved}</small>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
