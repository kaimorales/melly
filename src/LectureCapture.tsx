import { useEffect, useRef, useState } from 'react';
import { backend, nativeApp } from './backend';
import type { ProjectFile } from './ProjectFiles';
import type { LearningTarget } from './learning-source';
import { studyChanged } from './study-api';

export function LectureCapture({ projectId, onBack, onRead }: {
  projectId: string; onBack: () => void; onRead: (source: LearningTarget) => void;
}) {
  const [title, setTitle] = useState('');
  const [language, setLanguage] = useState(navigator.language || 'en-US');
  const [consent, setConsent] = useState(false);
  const [text, setText] = useState('');
  const [pasting, setPasting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const live = useRef(false);
  const pending = useRef(false);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  async function capture(mode: 'record' | 'audio' | 'text') {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError('');
    try {
      const file = mode === 'text'
        ? await backend.invoke<ProjectFile>('lecture_save_text', { projectId, title, text })
        : await backend.invoke<ProjectFile | null>('lecture_capture_audio', { projectId, title, language, consent, record: mode === 'record' });
      if (file) {
        studyChanged(projectId);
        if (live.current) onRead({ kind: 'file', id: file.id, title: file.name });
      }
    } catch (failure) { if (live.current) setError(String(failure)); }
    finally { pending.current = false; if (live.current) setBusy(false); }
  }
  return <section className="study-surface" aria-label="Lecture capture">
    <button data-library-entry className="text-action" onClick={onBack}>Back</button>
    <h2>Lecture capture</h2><p className="study-muted">Save a transcript as a searchable project file. Open any line to ask a question or make a note.</p>
    <div className="concept-form"><label>Lecture title<input maxLength={100} placeholder="Use the recording’s name" value={title} onChange={e => setTitle(e.target.value)} disabled={busy} /></label></div>
    <section className="study-block"><h3>Audio</h3>
      <p className="study-muted">Record to a file you choose, or transcribe an existing recording. Speech recognition uses the language available on this Mac.</p>
      <div className="concept-form"><label>Spoken language<input maxLength={35} value={language} onChange={e => setLanguage(e.target.value)} placeholder="en-US" disabled={busy} /></label></div>
      <label><input type="checkbox" checked={consent} disabled={busy} onChange={e => setConsent(e.target.checked)} /> I have permission to record or transcribe this audio.</label>
      <div className="study-inline"><button className="button" disabled={!nativeApp || !consent || busy || !language.trim()} onClick={() => void capture('record')}>Record lecture…</button>
        <button className="text-action" disabled={!nativeApp || !consent || busy || !language.trim()} onClick={() => void capture('audio')}>Choose audio file…</button></div>
      {!nativeApp && <p className="study-muted">Audio capture is available in the Mac app.</p>}
    </section>
    <section className="study-block"><button className="text-action" aria-expanded={pasting} onClick={() => setPasting(open => !open)}>Paste a transcript</button>
      {pasting && <form className="concept-form" onSubmit={e => { e.preventDefault(); void capture('text'); }}>
        <label>Transcript<textarea rows={8} value={text} onChange={e => setText(e.target.value)} maxLength={1_000_000} disabled={busy} /></label>
        <button className="button" disabled={busy || !text.trim()}>Save transcript</button>
      </form>}
    </section>
    {busy && <p role="status">Preparing your transcript…</p>}
    {error && <p role="alert" className="dialog-error">{error}</p>}
  </section>;
}
