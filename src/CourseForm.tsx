import { useState, type FormEvent } from 'react';
import { Dialog } from './dialogs';
import type { Course } from './course-api';

export function CourseForm({
  initial,
  title,
  save,
  close,
  files,
  existing = [],
  adopt,
}: {
  initial: Course;
  title: string;
  save: (course: Course) => Promise<void>;
  close: () => void;
  files?: string[];
  existing?: { id: string; title: string }[];
  adopt?: (id: string) => Promise<void>;
}) {
  const [form, setForm] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const isEdit = title === 'Class settings' || title === 'Course details';
  const run = async (operation: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await operation();
      close();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (form.title.trim() && !busy) void run(() => save(form));
  };
  return (
    <Dialog
      title={title}
      onClose={() => {
        if (!busy) close();
      }}
    >
      <form className="course-form" onSubmit={submit}>
        {files?.length && (
          <p className="course-note">
            {files.length} files selected · {files.join(', ')}
          </p>
        )}
        <label>
          Class name
          <input
            data-autofocus
            required
            maxLength={80}
            value={form.title}
            placeholder="Biology 101"
            onChange={(e) => setForm({ ...form, title: e.target.value })}
          />
        </label>
        <details open={isEdit || initial.goal || initial.examDate || initial.minutes ? true : undefined}>
          <summary>Exam date, goal, and study time</summary>
          <label>
            What do you want to focus on?
            <textarea
              maxLength={1000}
              value={form.goal}
              onChange={(e) => setForm({ ...form, goal: e.target.value })}
            />
          </label>
          <div className="course-form-pair">
            <label>
              Exam date
              <input
                type="date"
                value={form.examDate || ''}
                onChange={(e) => setForm({ ...form, examDate: e.target.value || null })}
              />
            </label>
            <label>
              Minutes per day
              <input
                type="number"
                min="1"
                max="1440"
                value={form.minutes ?? ''}
                onChange={(e) =>
                  setForm({ ...form, minutes: e.target.value ? Number(e.target.value) : null })
                }
              />
            </label>
          </div>
        </details>
        {existing.length > 0 && adopt && (
          <details>
            <summary>Use an existing folder</summary>
            <div className="course-saved-list">
              {existing.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => void run(() => adopt(f.id))}
                >
                  {f.title}
                </button>
              ))}
            </div>
          </details>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="dialog-actions">
          <button className="button" type="button" onClick={close} disabled={busy}>
            Cancel
          </button>
          <button className="button primary" disabled={busy || !form.title.trim()}>
            {isEdit ? 'Save changes' : 'Add class'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
