import { useEffect, useState } from 'react';
import { backend } from './backend';
import { Dialog } from './dialogs';
import type { StudySource } from './study-types';
import type { FileReaderPage } from './reader-types';
import {
  materialRoles,
  materialsApi,
  type CourseMaterial,
  type CourseGuidance,
  type CourseImportState,
  type MaterialRole,
  type OutlineItem,
} from './course-materials-api';
import './course-materials.css';

function CourseDocument({
  projectId,
  fileId,
  title,
  source,
  close,
}: {
  projectId: string;
  fileId: string;
  title: string;
  source?: StudySource;
  close: () => void;
}) {
  const [page, setPage] = useState<FileReaderPage | null>(null);
  const [number, setNumber] = useState<number>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setError('');
    setPage(null);
    void backend
      .invoke<FileReaderPage>('reader_file_page', {
        projectId,
        fileId,
        page: number,
        locator: number ? null : source?.locator,
        quote: number ? null : source?.quote,
      })
      .then((p) => {
        if (active) setPage(p);
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, [projectId, fileId, number, source]);
  const unit = page?.format === 'slides' ? 'Slide' : 'Page';
  return (
    <Dialog title={title} onClose={close} className="course-source-dialog">
      <div className="course-source-bar">
        <button
          type="button"
          className="button"
          onClick={() => void materialsApi.original(projectId, fileId).catch((e) => setError(String(e)))}
        >
          Open original
        </button>
        {page && (
          <div className="course-source-pages">
            <button
              type="button"
              className="button"
              disabled={page.page <= 1}
              onClick={() => setNumber(page.page - 1)}
            >
              Previous
            </button>
            <span>
              {unit} {page.page} of {page.pageCount}
            </span>
            <button
              type="button"
              className="button"
              disabled={page.page >= page.pageCount}
              onClick={() => setNumber(page.page + 1)}
            >
              Next
            </button>
          </div>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {!page && !error && <p role="status">Opening source…</p>}
      {source && !number && <blockquote className="course-source-quote">{source.quote}</blockquote>}
      {page?.anchorMissing && <p role="status">The saved passage could not be located in this version.</p>}
      {page && (
        <div className="course-source-body">
          {page.image ? (
            <img alt={'Original page ' + page.page} src={page.image.dataUrl} />
          ) : page.blocks.length ? (
            page.blocks.map((b, i) => <p key={i}>{b.text}</p>)
          ) : (
            <p>No readable text on this page. Open the original to inspect it.</p>
          )}
        </div>
      )}
    </Dialog>
  );
}

export function CourseCitation({
  projectId,
  sourceId,
  source,
  label,
}: {
  projectId: string;
  sourceId?: string;
  source?: StudySource;
  label?: string;
}) {
  const [open, setOpen] = useState<StudySource | null>(null),
    [error, setError] = useState('');
  return (
    <>
      <button
        type="button"
        className="button course-citation"
        onClick={() => {
          setError('');
          void materialsApi
            .open(projectId, sourceId, source)
            .then(setOpen)
            .catch((e) => setError(String(e)));
        }}
      >
        {label || source?.title || 'View source'}
      </button>
      {error && <span role="alert">{error}</span>}
      {open && (
        <CourseDocument
          projectId={projectId}
          fileId={open.id}
          title={open.title}
          source={open}
          close={() => setOpen(null)}
        />
      )}
    </>
  );
}

export function CourseMaterials({
  projectId,
  onChange,
  importState,
  importBusy,
  addFiles,
}: {
  projectId: string;
  onChange: () => void;
  importState: CourseImportState | null;
  importBusy: boolean;
  addFiles: () => void;
}) {
  const [files, setFiles] = useState<CourseMaterial[]>([]);
  const [editing, setEditing] = useState(false),
    [error, setError] = useState('');
  const result = importState?.results ?? [];
  const working = editing || importBusy;
  const [open, setOpen] = useState<CourseMaterial | null>(null),
    [remove, setRemove] = useState<CourseMaterial | null>(null);
  useEffect(() => {
    let active = true;
    setFiles([]);
    setError('');
    void materialsApi
      .list(projectId)
      .then((v) => {
        if (active) setFiles(v);
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, [projectId]);
  async function run(action: () => Promise<void>) {
    setEditing(true);
    setError('');
    try {
      await action();
      setFiles(await materialsApi.list(projectId));
      onChange();
    } catch (e) {
      setError(String(e));
    } finally {
      setEditing(false);
    }
  }
  return (
    <section className="course-materials" aria-label="Course materials">
      <div className="course-material-heading">
        <button type="button" className="button" disabled={working} onClick={addFiles}>
          Add files…
        </button>
      </div>
      {!files.length && (
        <p>
          Drop a syllabus, slides, notes, readings or a practice set here. Melly imports text, Markdown, PDF,
          PowerPoint and images on your Mac.
        </p>
      )}
      {importState?.busy && <p role="status">{importState.progress || 'Preparing materials…'}</p>}
      {!!result.length && (
        <div role="status" className="course-import-result">
          {result.some((x) => x.status === 'added') && (
            <span>{result.filter((x) => x.status === 'added').length} added. </span>
          )}
          {result.some((x) => x.status === 'duplicate') && (
            <span>{result.filter((x) => x.status === 'duplicate').length} already in this course. </span>
          )}
          {result
            .filter((x) => x.status === 'failed')
            .map((x, i) => (
              <div key={i}>
                {x.name} — {x.detail}{' '}
                <button type="button" className="button" disabled={working} onClick={addFiles}>
                  Choose file to retry
                </button>
              </div>
            ))}
        </div>
      )}
      {(error || importState?.error) && <p role="alert">{error || importState?.error}</p>}
      <ul className="course-material-list">
        {files.map((m) => (
          <li key={m.file.id}>
            <div className="course-source-row">
              <button type="button" className="button course-source-name" onClick={() => setOpen(m)}>
                {m.file.name}
              </button>
              <label>
                <select
                  aria-label={'Type of ' + m.file.name}
                  value={m.role}
                  disabled={working}
                  onChange={(e) =>
                    void run(() => materialsApi.role(projectId, m.file.id, e.target.value as MaterialRole))
                  }
                >
                  {Object.entries(materialRoles).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="button"
                aria-label={'Remove ' + m.file.name}
                disabled={working}
                onClick={() => setRemove(m)}
              >
                Remove
              </button>
            </div>
            {m.warning && <small>{m.warning}</small>}
            {(m.answerContent || m.role === 'answer_key' || m.role === 'disputed') && (
              <small>Excluded from lesson prompts and practice.</small>
            )}
          </li>
        ))}
      </ul>
      {open && (
        <CourseDocument
          projectId={projectId}
          fileId={open.file.id}
          title={open.file.name}
          close={() => setOpen(null)}
        />
      )}
      {remove && (
        <Dialog title="Remove course material?" onClose={() => setRemove(null)}>
          <p>
            The course copy of {remove.file.name} moves to Trash. Your previous attempts stay in Progress.
          </p>
          <div className="course-material-actions">
            <button className="button" onClick={() => setRemove(null)}>
              Cancel
            </button>
            <button
              className="button"
              onClick={() => {
                setRemove(null);
                void run(() => materialsApi.remove(projectId, remove.file.id));
              }}
            >
              Remove material
            </button>
          </div>
        </Dialog>
      )}
    </section>
  );
}

export function CourseOutlineEditor({
  projectId,
  onChange,
  onStudy,
  onSuggest,
}: {
  projectId: string;
  onChange: () => void;
  onStudy?: (name: string) => void;
  onSuggest?: () => Promise<OutlineItem[]>;
}) {
  const [guidance, setGuidance] = useState<CourseGuidance[]>([]);
  useEffect(() => {
    let live = true;
    setGuidance([]);
    void materialsApi
      .guidance(projectId)
      .then((v) => {
        if (live) setGuidance(v);
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [projectId]);
  const [items, setItems] = useState<OutlineItem[]>([]),
    [draft, setDraft] = useState<OutlineItem[] | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [suggested, setSuggested] = useState(false);
  useEffect(() => {
    let active = true;
    setDraft(null);
    setError('');
    void materialsApi
      .outline(projectId)
      .then((v) => {
        if (active) setItems(v);
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, [projectId]);
  async function save() {
    if (!draft) return;
    setBusy(true);
    setError('');
    try {
      const edited = draft.map((i) => ({ ...i, name: i.name.trim() }));
      await materialsApi.save(projectId, edited);
      setItems(edited);
      setDraft(null);
      setSuggested(false);
      onChange();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function suggest() {
    if (!onSuggest) return;
    setBusy(true);
    setError('');
    try {
      const v = await onSuggest();
      if (!v.length)
        throw new Error('Your materials did not yield a supported outline. Add a topic or source.');
      setDraft(v);
      setSuggested(true);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  function move(index: number, to: number) {
    if (!draft) return;
    const next = [...draft];
    next.splice(to, 0, ...next.splice(index, 1));
    setDraft(next);
  }
  return (
    <section className="course-outline" aria-label="Lesson outline">
      <div className="course-material-heading">
        <h3>Lesson outline</h3>
        <div className="course-material-actions">
          {onSuggest && !draft && (
            <button type="button" className="button" disabled={busy} onClick={() => void suggest()}>
              {busy ? 'Preparing…' : 'Suggest outline'}
            </button>
          )}
          {!draft && (
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => {
                setDraft(items.map((i) => ({ ...i })));
                setSuggested(false);
              }}
            >
              Edit outline
            </button>
          )}
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
      {guidance.length > 0 && (
        <div className="course-syllabus-guidance">
          {guidance.map(({ kind, source }) => (
            <div key={source.id + source.locator + source.quote}>
              <strong>{kind === 'assessment' ? 'Assessment scope' : 'Prerequisite'}</strong>
              <p>{source.quote}</p>
              <CourseCitation projectId={projectId} source={source} label={source.title} />
            </div>
          ))}
        </div>
      )}
      {draft ? (
        <>
          <p>
            {suggested
              ? 'Review these suggested topics before replacing your outline.'
              : 'Study topics from the top down. Move a topic up to prioritize it.'}
          </p>
          <ol className="course-outline-list">
            {draft.map((item, i) => (
              <li key={i}>
                <input
                  aria-label={'Topic ' + (i + 1)}
                  maxLength={120}
                  value={item.name}
                  onChange={(e) =>
                    setDraft(draft.map((v, j) => (j === i ? { name: e.target.value, sourceId: null } : v)))
                  }
                />
                <button
                  className="button"
                  aria-label={'Move ' + item.name + ' up'}
                  disabled={i === 0}
                  onClick={() => move(i, i - 1)}
                >
                  ↑
                </button>
                <button
                  className="button"
                  aria-label={'Move ' + item.name + ' down'}
                  disabled={i === draft.length - 1}
                  onClick={() => move(i, i + 1)}
                >
                  ↓
                </button>
                <button
                  className="button"
                  aria-label={'Remove topic ' + (i + 1)}
                  onClick={() => setDraft(draft.filter((_, j) => j !== i))}
                >
                  Remove
                </button>
                {item.sourceId && <CourseCitation projectId={projectId} sourceId={item.sourceId} />}
              </li>
            ))}
          </ol>
          <div className="course-material-actions">
            <button
              className="button"
              disabled={busy || draft.length >= 32}
              onClick={() => setDraft([...draft, { name: '', sourceId: null }])}
            >
              Add topic
            </button>
            <button className="button" disabled={busy} onClick={() => setDraft(null)}>
              Cancel
            </button>
            <button
              className="button primary"
              disabled={busy || draft.some((i) => !i.name.trim())}
              onClick={() => void save()}
            >
              Save outline
            </button>
          </div>
        </>
      ) : items.length ? (
        <ol className="course-outline-list">
          {items.map((item) => (
            <li key={item.name}>
              {onStudy ? (
                <button type="button" className="button" onClick={() => onStudy(item.name)}>
                  {item.name}
                </button>
              ) : (
                <span>{item.name}</span>
              )}
              {item.sourceId && <CourseCitation projectId={projectId} sourceId={item.sourceId} />}
            </li>
          ))}
        </ol>
      ) : (
        <p>Add a topic, or import course materials to propose an outline.</p>
      )}
    </section>
  );
}
