import { useEffect, useState } from 'react';
import { Icon } from './icons';
import { CourseDocument } from './CourseDocument';
import { Dialog } from './dialogs';
import type { StudySource } from './study-types';
import {
  materialRoles,
  canStudyMaterial,
  type MaterialStudyTarget,
  materialsApi,
  type CourseMaterial,
  type CourseGuidance,
  type CourseImportState,
  type MaterialRole,
  type OutlineItem,
} from './course-materials-api';
import './course-materials.css';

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
          mode="citation"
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
  openFileId,
  consumeOpenFile,
  addFiles,
  files,
  study,
}: {
  projectId: string;
  onChange: () => void;
  importState: CourseImportState | null;
  importBusy: boolean;
  openFileId?: string;
  consumeOpenFile: () => void;
  addFiles: () => void;
  files: CourseMaterial[] | null;
  study: (source: MaterialStudyTarget) => void;
}) {
  const [editing, setEditing] = useState(false),
    [error, setError] = useState('');
  const result = importState?.results ?? [];
  const working = editing || importBusy;
  const [open, setOpen] = useState<CourseMaterial | null>(null),
    [remove, setRemove] = useState<CourseMaterial | null>(null);
  useEffect(() => {
    if (!openFileId) return;
    const file = files?.find((item) => item.file.id === openFileId);
    if (file) {
      setOpen(file);
      consumeOpenFile();
    }
  }, [openFileId, files, consumeOpenFile]);
  useEffect(() => {
    if (importState?.busy) setOpen(null);
  }, [importState?.busy]);
  async function run(action: () => Promise<void>) {
    setEditing(true);
    setError('');
    try {
      await action();
      onChange();
    } catch (e) {
      setError(String(e));
    } finally {
      setEditing(false);
    }
  }
  if (open) {
    const allowed = !open.answerContent && open.role !== 'answer_key' && open.role !== 'disputed';
    const readingStatus = !allowed
      ? 'This source is excluded from tutor requests. You can read it and add notes.'
      : open.indexedPassages === 0
        ? 'Melly could not index readable text for a lesson. Add a searchable PDF or a text copy in Materials.'
        : undefined;
    return (
      <CourseDocument
        mode="reader"
        projectId={projectId}
        fileId={open.file.id}
        title={open.file.name}
        close={() => setOpen(null)}
        discuss={allowed}
        readingStatus={readingStatus}
        studyBusy={working}
        indexingDetails={open.warning}
        study={canStudyMaterial(open) ? study : undefined}
      />
    );
  }
  return (
    <section className="course-materials" aria-label="Course materials">
      <div className="course-material-heading">
        <h1>Course materials</h1>
        <button type="button" className="button" disabled={working} onClick={addFiles}>
          <Icon name="plus" />
          Add files…
        </button>
      </div>
      {!files && !importState?.busy && <p role="status">Loading materials…</p>}
      {files?.length === 0 && !importState?.busy && (
        <p>Drop a syllabus, slides, notes, readings or a practice set here.</p>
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
      {(error || importState?.error) && (
        <div role="alert">
          <p>{error || importState?.error}</p>
          {importState?.error && (
            <button type="button" className="button" disabled={working} onClick={addFiles}>
              Choose files to retry
            </button>
          )}
        </div>
      )}
      <ul className="course-material-list">
        {files?.map((m) => {
          const excluded = m.answerContent || m.role === 'answer_key' || m.role === 'disputed';
          const suffix = m.file.name.split('.').pop()?.toUpperCase();
          const status = excluded
            ? 'Excluded from lesson prompts and practice.'
            : m.indexedPassages > 0
              ? 'Ready to study'
              : 'No indexed text. Add a text copy to study this file.';
          return (
            <li key={m.file.id}>
              <div className="course-source-row">
                <div className="course-file-title">
                  <Icon name="book" />
                  <div>
                    <strong>{m.file.name}</strong>
                    <small>
                      {suffix ? suffix + ' · ' : ''}
                      {status}
                    </small>
                  </div>
                </div>
                <button
                  type="button"
                  className="button"
                  onClick={() => setOpen(m)}
                  aria-label={'Read ' + m.file.name}
                >
                  Read
                </button>
                {canStudyMaterial(m) && (
                  <button
                    type="button"
                    className="button primary"
                    disabled={working}
                    aria-label={'Study ' + m.file.name}
                    onClick={() => study({ fileId: m.file.id, title: m.file.name })}
                  >
                    Study
                    <Icon name="right" />
                  </button>
                )}
              </div>
              <div className="course-file-controls">
                <label>
                  <span>Type</span>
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
              {m.warning && <small className="course-file-warning">{m.warning}</small>}
            </li>
          );
        })}
      </ul>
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
