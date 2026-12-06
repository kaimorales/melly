import { useEffect, useState } from 'react';
import { Icon } from './icons';
import { CourseDocument } from './CourseDocument';
import { CourseLecture, CourseLectureTranscript, type LectureTutor } from './CourseLecture';
import { isLectureRecording, isTimedTranscript, timeLocator } from './course-lecture-api';
import { useCourseNeedsConsult, useCourseSourceConsult } from './CourseReaderDiscussion';
import { Dialog } from './dialogs';
import { describeLocation, type StudySource } from './study-types';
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
  const consult = useCourseSourceConsult();
  const [open, setOpen] = useState<StudySource | null>(null),
    [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  return (
    <>
      <button
        type="button"
        className="button course-citation"
        disabled={loading}
        onClick={() => {
          setError('');
          setLoading(true);
          void consult()
            .then(() => materialsApi.open(projectId, sourceId, source))
            .then(setOpen)
            .catch((e) => setError(String(e)))
            .finally(() => setLoading(false));
        }}
      >
        {label || (source && timeLocator(source.locator) ? source.title + ' · ' + describeLocation(source) : source?.title) || 'View source'}
      </button>
      {error && <span role="alert">{error}</span>}
      {open && timeLocator(open.locator) ? (
        <CourseLectureTranscript
          projectId={projectId}
          fileId={open.id}
          name={open.title}
          source={open}
          mode="citation"
          close={() => setOpen(null)}
        />
      ) : open && (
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
  active,
  lectureTutor,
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
  active: boolean;
  lectureTutor?: LectureTutor;
}) {
  const consult = useCourseSourceConsult();
  const needsConsult = useCourseNeedsConsult();
  const [editing, setEditing] = useState(false),
    [error, setError] = useState('');
  const result = importState?.results ?? [];
  const working = editing || importBusy;
  const [open, setOpen] = useState<CourseMaterial | null>(null),
    [remove, setRemove] = useState<CourseMaterial | null>(null);
  const [approved, setApproved] = useState<{ id: string; consult: typeof consult } | null>(null);
  const [consultError, setConsultError] = useState('');
  const [consultRetry, setConsultRetry] = useState(0);
  const openId = open?.file.id;
  const canShowReader =
    !needsConsult || (!!openId && approved !== null && approved.id === openId && approved.consult === consult);
  useEffect(() => {
    if (!files || !open) return;
    const current = files.find((item) => item.file.id === open.file.id);
    if (!current) {
      setOpen(null);
      setApproved(null);
    } else if (
      current.role !== open.role ||
      current.warning !== open.warning ||
      current.indexedPassages !== open.indexedPassages ||
      current.answerContent !== open.answerContent ||
      current.file.name !== open.file.name
    ) {
      setOpen(current);
    }
  }, [files, open]);
  useEffect(() => {
    let current = true;
    setConsultError('');
    if (!active || !openId || !needsConsult) return;
    if (approved?.id === openId && approved.consult === consult) return;
    void consult()
      .then(() => {
        if (current) setApproved({ id: openId, consult });
      })
      .catch((reason) => {
        if (current) setConsultError(String(reason));
      });
    return () => {
      current = false;
    };
  }, [active, openId, needsConsult, consult, consultRetry]);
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
    const close = () => {
      setOpen(null);
      setApproved(null);
    };
    const allowed = !open.answerContent && open.role !== 'answer_key' && open.role !== 'disputed';
    const readingStatus = !allowed
      ? 'Hidden from tutor — you can still read it and add notes.'
      : open.indexedPassages === 0
        ? 'Melly couldn’t read text from this file. Try adding a searchable PDF or text copy.'
        : undefined;
    return (
      <>
        {!canShowReader && (
          <section className="course-materials">
            <button type="button" className="button" onClick={close}>
              Back to files
            </button>
            {consultError ? (
              <div role="alert">
                <p>{consultError}</p>
                <button
                  type="button"
                  className="button"
                  onClick={() => setConsultRetry((value) => value + 1)}
                >
                  Retry opening file
                </button>
              </div>
            ) : (
              <p role="status">Opening file…</p>
            )}
          </section>
        )}
        <div hidden={!canShowReader}>
          {isLectureRecording(open.file.name) ? (
            <CourseLecture
              key={open.file.id}
              projectId={projectId}
              fileId={open.file.id}
              name={open.file.name}
              active={active && canShowReader}
              close={close}
              onChange={onChange}
              tutor={lectureTutor}
            />
          ) : isTimedTranscript(open.file.name) ? (
            <CourseLectureTranscript
              key={open.file.id}
              projectId={projectId}
              fileId={open.file.id}
              name={open.file.name}
              mode="reader"
              active={active && canShowReader}
              close={close}
              onChange={onChange}
              tutor={lectureTutor}
            />
          ) : (
            <CourseDocument
              key={open.file.id}
              mode="reader"
              projectId={projectId}
              fileId={open.file.id}
              title={open.file.name}
              close={close}
              discuss={allowed}
              readingStatus={readingStatus}
              studyBusy={working}
              indexingDetails={open.warning}
              study={canStudyMaterial(open) ? study : undefined}
            />
          )}
        </div>
      </>
    );
  }
  return (
    <section className="course-materials" aria-label="Class files">
      <div className="course-material-heading">
        <h1>Files</h1>
        <button type="button" className="button" disabled={working} onClick={addFiles}>
          <Icon name="plus" />
          Add files…
        </button>
      </div>
      {!files && !importState?.busy && <p role="status">Loading files…</p>}
      {files?.length === 0 && !importState?.busy && (
        <p>Drop your slides, PDFs, notes, or a lecture recording here.</p>
      )}
      {importState?.busy && <p role="status">{importState.progress || 'Preparing files…'}</p>}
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
          const lecture = isLectureRecording(m.file.name);
          const timed = isTimedTranscript(m.file.name);
          const excluded = m.answerContent || m.role === 'answer_key' || m.role === 'disputed';
          const suffix = m.file.name.split('.').pop()?.toUpperCase();
          const status = lecture
            ? 'Lecture recording'
            : timed && !excluded
              ? 'Transcript'
              : excluded
                ? 'Hidden from tutor'
                : m.indexedPassages > 0
                  ? 'Ready'
                  : 'Text couldn’t be read — try a searchable PDF or notes';
          return (
            <li key={m.file.id}>
              <div className="course-source-row">
                <div className="course-file-title">
                  <Icon name={lecture ? 'mic' : 'book'} />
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
                  aria-label={(lecture ? 'Open lecture ' : 'Read ') + m.file.name}
                >
                  {lecture ? 'Open lecture' : 'Read'}
                </button>
                <details className="course-file-menu">
                  <summary className="icon-button" aria-label={'Options for ' + m.file.name}>
                    <Icon name="more" />
                  </summary>
                  <div className="course-file-options">
                    {canStudyMaterial(m) && (
                      <button
                        type="button"
                        className="button"
                        disabled={working}
                        aria-label={'Study ' + m.file.name}
                        onClick={() => study({ fileId: m.file.id, title: m.file.name })}
                      >
                        Study this file
                      </button>
                    )}
                    <label>
                      <span>File type</span>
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
                </details>
              </div>
              {m.warning && <small className="course-file-warning">{m.warning}</small>}
            </li>
          );
        })}
      </ul>
      {remove && (
        <Dialog title="Remove file?" onClose={() => setRemove(null)}>
          <p>
            The course copy of {remove.file.name} moves to Trash.
            {isLectureRecording(remove.file.name) ? ' This removes its timestamped notes and saved position.' : ''}
            {' Your past answers stay saved in your study plan.'}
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
              Remove file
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
