import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Dialog } from './dialogs';
import { Icon } from './icons';
import {
  CHAPTER_MS,
  formatLectureTime,
  lectureApi,
  timeLocator,
  type Lecture,
  type LectureNote,
  type LectureRecall,
  type LectureReference,
  type LectureTranscript,
} from './course-lecture-api';
import type { ProjectFile } from './ProjectFiles';
import type { StudySource } from './study-types';
import type { TutorRequest } from './useCourseTutor';
import './course-lecture.css';

export interface LectureTutor {
  request: TutorRequest;
  pending: boolean;
  configured: boolean;
}

interface LectureViewerProps {
  projectId: string;
  fileId: string;
  name: string;
  active?: boolean;
  startMs?: number;
  source?: StudySource;
  close: () => void;
  onChange?: () => void;
  tutor?: LectureTutor;
}

const time = formatLectureTime;

function LectureHeader({ name, close }: { name: string; close: () => void }) {
  return (
    <header className="lecture-header">
      <button className="button" onClick={close}>
        Back to files
      </button>
      <h2>{name}</h2>
    </header>
  );
}

export function CourseLecture(props: LectureViewerProps) {
  const { projectId, fileId, name, close } = props;
  const [data, setData] = useState<Lecture | null>(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let current = true;
    setData(null);
    setError('');
    void lectureApi
      .load(projectId, fileId)
      .then((lecture) => {
        if (current) setData(lecture);
      })
      .catch((error) => {
        if (current) setError(String(error));
      });
    return () => {
      current = false;
    };
  }, [projectId, fileId, reload]);
  if (data) return <LecturePlayer {...props} key={data.file.id} data={data} />;
  return (
    <section className="course-lecture" aria-label="Lecture">
      <LectureHeader name={name} close={close} />
      {error ? (
        <div role="alert">
          <p>{error}</p>
          <button className="button" onClick={() => setReload((value) => value + 1)}>
            Retry
          </button>
        </div>
      ) : (
        <p role="status">Opening lecture…</p>
      )}
    </section>
  );
}

function LecturePlayer({
  projectId,
  fileId,
  name,
  active = true,
  startMs,
  source,
  close,
  onChange,
  tutor,
  data,
}: LectureViewerProps & { data: Lecture }) {
  const video = useRef<HTMLVideoElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const media = data.audio ? audio : video;
  const loaded = useRef(false);
  const lastSaved = useRef(data.positionMs);
  const lastWrite = useRef(0);
  const pendingWrite = useRef(Promise.resolve());
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [positionError, setPositionError] = useState('');
  const [ready, setReady] = useState(false);
  const [notes, setNotes] = useState(data.notes);
  const [draft, setDraft] = useState<{ positionMs: number; body: string } | null>(null);
  const [busyNote, setBusyNote] = useState(false);
  const [pendingRemove, setPendingRemove] = useState<LectureNote | null>(null);
  const [track, setTrack] = useState(data.transcript);
  const [trackError, setTrackError] = useState(data.transcriptError ?? '');
  const [busyTrack, setBusyTrack] = useState(false);
  const [showTranscript, setShowTranscript] = useState(false);
  const [captionsOn, setCaptionsOn] = useState(false);
  const textTrack = useRef<TextTrack | null>(null);
  const cueTrack = useRef<VTTCue[]>([]);
  const [recallAt, setRecallAt] = useState<number | null>(null);
  const noteInput = useId();
  const mediaUrl = lectureApi.mediaUrl(projectId, fileId);

  function position() {
    return Math.round((media.current?.currentTime ?? 0) * 1000);
  }

  function persist(force = false, current = position()) {
    if (!loaded.current || !Number.isFinite(current)) return;
    const now = Date.now();
    if (current === lastSaved.current || (!force && now - lastWrite.current < 6000)) return;
    lastSaved.current = current;
    lastWrite.current = now;
    pendingWrite.current = pendingWrite.current
      .then(() => lectureApi.savePosition(projectId, fileId, current))
      .then(() => setPositionError(''))
      .catch(() => {
        setPositionError('Could not save your playback position.');
        if (lastSaved.current === current) lastSaved.current = -1;
      });
  }
  const persistCurrent = useRef(persist);
  persistCurrent.current = persist;
  useEffect(() => {
    const element = media.current;
    const save = () => persistCurrent.current(true);
    window.addEventListener('pagehide', save);
    return () => {
      window.removeEventListener('pagehide', save);
      if (element) persistCurrent.current(true, Math.round(element.currentTime * 1000));
    };
  }, [media]);
  useEffect(() => {
    if (!active) {
      media.current?.pause();
      persistCurrent.current(true);
    }
  }, [active, media]);

  useEffect(() => {
    const element = media.current;
    if (!track?.cues.length || !element || typeof VTTCue === 'undefined') return;
    const current = textTrack.current ?? element.addTextTrack('captions', 'Lecture captions');
    textTrack.current = current;
    cueTrack.current.forEach((cue) => current.removeCue(cue));
    cueTrack.current = track.cues.map(({ startMs, endMs, text }) => {
      const cue = new VTTCue(
        startMs / 1000,
        endMs / 1000,
        text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
      );
      current.addCue(cue);
      return cue;
    });
    current.mode = captionsOn ? 'showing' : 'hidden';
    return () => {
      cueTrack.current.forEach((cue) => current.removeCue(cue));
      cueTrack.current = [];
      current.mode = 'disabled';
    };
  }, [media, track]);
  useEffect(() => {
    if (textTrack.current && track?.cues.length) textTrack.current.mode = captionsOn ? 'showing' : 'hidden';
  }, [captionsOn, track]);

  function seek(milliseconds: number) {
    const player = media.current;
    if (!player || player.readyState === 0 || !Number.isFinite(milliseconds)) return;
    const seconds = milliseconds / 1000;
    player.currentTime = Number.isFinite(player.duration) ? Math.min(seconds, player.duration) : seconds;
  }
  function metadata() {
    const first = startMs ?? data.positionMs;
    if (first > 0) seek(first);
    loaded.current = true;
    setReady(true);
  }
  async function saveNote() {
    if (!draft || !draft.body.trim() || busyNote) return;
    setBusyNote(true);
    setError('');
    try {
      const note = await lectureApi.addNote(projectId, fileId, draft.positionMs, draft.body);
      setNotes((items) => [...items, note].sort((a, b) => a.positionMs - b.positionMs));
      setDraft(null);
      setStatus('Note saved at ' + time(note.positionMs) + '.');
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusyNote(false);
    }
  }
  async function removeNote(note: LectureNote) {
    setError('');
    try {
      await lectureApi.removeNote(projectId, fileId, note.id);
      setNotes((items) => items.filter((item) => item.id !== note.id));
      setPendingRemove(null);
      setStatus('Note removed.');
    } catch (reason) {
      setPendingRemove(null);
      setError(String(reason));
    }
  }
  async function attach() {
    setBusyTrack(true);
    setTrackError('');
    try {
      const next = await lectureApi.attach(projectId, fileId);
      if (next) {
        setTrack(next);
        setRecallAt(null);
        setStatus('Transcript added to your files.');
        onChange?.();
      }
    } catch (reason) {
      setTrackError(String(reason));
    } finally {
      setBusyTrack(false);
    }
  }

  const playerEvents = {
    src: mediaUrl,
    controls: true,
    preload: active ? 'metadata' : 'none',
    onLoadedMetadata: metadata,
    onTimeUpdate: () => persist(),
    onSeeked: () => persist(true),
    onPause: () => persist(true),
    onEnded: () => persist(true, 0),
    onError: () => setError('Melly could not play this recording. Try an H.264 MP4 or an MP3.'),
    'aria-label': name,
  };

  return (
    <section className="course-lecture" aria-label="Lecture">
      <LectureHeader name={name} close={close} />
      {data.audio ? (
        <div className="lecture-audio">
          <Icon name="mic" />
          <audio ref={audio} {...playerEvents} />
        </div>
      ) : (
        <video ref={video} {...playerEvents} playsInline />
      )}
      {source && (
        <blockquote className="course-source-quote">
          {startMs !== undefined && <b>{time(startMs)} </b>}
          {source.quote}
        </blockquote>
      )}
      <div className="lecture-actions">
        <button
          className="button"
          disabled={!ready || !!draft}
          onClick={() => {
            setDraft({ positionMs: position(), body: '' });
            setStatus('');
            setError('');
          }}
        >
          <Icon name="plus" /> Add note at this time
        </button>
        {!data.audio && !!track?.cues.length && typeof VTTCue !== 'undefined' && (
          <button
            className="button"
            aria-pressed={captionsOn}
            onClick={() => setCaptionsOn((value) => !value)}
          >
            Captions
          </button>
        )}
        <button className="button" disabled={busyTrack} onClick={() => void attach()}>
          {busyTrack
            ? 'Importing transcript…'
            : track
              ? 'Add another transcript…'
              : 'Add captions or transcript…'}
        </button>
        {track && (
          <button
            className="button"
            aria-expanded={showTranscript}
            onClick={() => setShowTranscript((value) => !value)}
          >
            {showTranscript ? 'Hide transcript' : 'Read transcript'}
          </button>
        )}
      </div>
      {!track && !trackError && (
        <small className="lecture-detail">Works with .vtt, .srt, or plain .txt files.</small>
      )}
      {trackError && (
        <p role="alert" className="course-error">
          {trackError}
        </p>
      )}
      {positionError && (
        <p role="alert" className="course-error">
          {positionError}
        </p>
      )}
      {error && (
        <p role="alert" className="course-error">
          {error}
        </p>
      )}
      <span role="status" className="lecture-status">
        {status}
      </span>
      {showTranscript && track && <TranscriptText data={track} jump={seek} />}
      <div className="lecture-study-tools">
        <section className="lecture-notes" aria-label="Timestamped notes">
          <h3>Timestamped notes</h3>
          {draft && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void saveNote();
              }}
            >
              <label htmlFor={noteInput}>Note at {time(draft.positionMs)}</label>
              <textarea
                id={noteInput}
                autoFocus
                rows={3}
                maxLength={4000}
                value={draft.body}
                onChange={(event) => setDraft({ ...draft, body: event.target.value })}
                placeholder="What do you want to remember?"
              />
              <div className="lecture-actions">
                <button className="button primary" disabled={busyNote || !draft.body.trim()} type="submit">
                  {busyNote ? 'Saving…' : 'Save note'}
                </button>
                <button className="button" disabled={busyNote} type="button" onClick={() => setDraft(null)}>
                  Cancel
                </button>
              </div>
            </form>
          )}
          {!notes.length && !draft && <p>Your notes will link back to the moment you saved them.</p>}
          {notes.length > 0 && (
            <ul>
              {notes.map((note) => (
                <li key={note.id}>
                  <button
                    className="button lecture-time"
                    disabled={!ready}
                    onClick={() => seek(note.positionMs)}
                    aria-label={'Jump to note at ' + time(note.positionMs)}
                  >
                    {time(note.positionMs)}
                  </button>
                  <p>{note.body}</p>
                  <button
                    className="icon-button"
                    aria-label={'Remove note at ' + time(note.positionMs)}
                    onClick={() => setPendingRemove(note)}
                  >
                    <Icon name="close" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="lecture-recall" aria-label="Quick self-check">
          <h3>Quick self-check</h3>
          {recallAt === null ? (
            <>
              <p>When you’re ready, try recalling an idea from this part of the lecture.</p>
              <button
                className="button"
                disabled={!ready || (!track && !notes.length)}
                onClick={() => {
                  media.current?.pause();
                  setRecallAt(position());
                }}
              >
                Quiz myself
              </button>
              {!track && !notes.length && (
                <small className="lecture-detail">
                  Add captions, a transcript, or a note to quiz yourself.
                </small>
              )}
            </>
          ) : (
            <ChapterRecall
              key={recallAt}
              projectId={projectId}
              fileId={fileId}
              positionMs={recallAt}
              jump={seek}
              close={() => setRecallAt(null)}
              tutor={tutor}
              keepWatching={() => {
                setRecallAt(null);
                void media.current?.play().catch(() => {});
              }}
            />
          )}
        </section>
      </div>
      {pendingRemove && (
        <Dialog title="Remove lecture note?" onClose={() => setPendingRemove(null)}>
          <p>{pendingRemove.body}</p>
          <div className="dialog-actions">
            <button className="button" onClick={() => setPendingRemove(null)}>
              Cancel
            </button>
            <button className="button" onClick={() => void removeNote(pendingRemove)}>
              Remove note
            </button>
          </div>
        </Dialog>
      )}
    </section>
  );
}

function ChapterRecall({
  projectId,
  fileId,
  positionMs,
  jump,
  close,
  keepWatching,
  tutor,
}: {
  projectId: string;
  fileId: string;
  positionMs: number;
  jump: (positionMs: number) => void;
  close: () => void;
  keepWatching: () => void;
  tutor?: LectureTutor;
}) {
  const [sources, setSources] = useState<LectureReference[] | null>(null);
  const [reply, setReply] = useState<LectureRecall | null>(null);
  const [show, setShow] = useState(false);
  const [answer, setAnswer] = useState('');
  const [error, setError] = useState('');
  const [tutorError, setTutorError] = useState('');
  const [requesting, setRequesting] = useState(false);
  const chapterStart = Math.floor(positionMs / CHAPTER_MS) * CHAPTER_MS;
  const answerId = useId();
  useEffect(() => {
    let live = true;
    void lectureApi
      .recallSources(projectId, fileId, positionMs)
      .then((value) => {
        if (live) setSources(value);
      })
      .catch((reason) => {
        if (live) setError(String(reason));
      });
    return () => {
      live = false;
    };
  }, [projectId, fileId, positionMs]);
  async function generate() {
    if (!tutor || requesting) return;
    setRequesting(true);
    setTutorError('');
    try {
      const result = await tutor.request((params) => lectureApi.tutorRecall(params, fileId, positionMs));
      setReply(result);
      setAnswer('');
      setShow(false);
    } catch (reason) {
      setTutorError(String(reason));
    } finally {
      setRequesting(false);
    }
  }
  const references = reply?.sources ?? sources;
  const solelyUntimed = !!references?.length && references.every((reference) => reference.startMs === null);
  return (
    <>
      {error && <p role="alert">{error}</p>}
      {!error && !sources && <p role="status">Finding source material…</p>}
      {!error && sources?.length === 0 && (
        <p>Add a note in this chapter or attach captions that cover it.</p>
      )}
      {!!sources?.length && (
        <>
          <small className="lecture-detail">
            {solelyUntimed ? 'Transcript' : 'Chapter starting at ' + time(chapterStart)}
          </small>
          <label htmlFor={answerId}>
            {reply?.question ?? 'What is one important idea you can explain from memory? Give an example.'}
          </label>
          <textarea
            id={answerId}
            rows={3}
            maxLength={4000}
            value={answer}
            onChange={(event) => setAnswer(event.target.value)}
          />
          <div className="lecture-actions">
            <button
              className="button"
              disabled={!answer.trim()}
              aria-expanded={show}
              onClick={() => setShow((value) => !value)}
            >
              {show ? 'Hide source check' : 'Check against source'}
            </button>
            {tutor?.configured && (
              <button
                className="button"
                disabled={tutor.pending || requesting}
                onClick={() => void generate()}
              >
                {requesting ? 'Preparing question…' : 'Ask tutor for a question'}
              </button>
            )}
          </div>
          {show && (
            <div className="lecture-recall-check">
              {reply?.check && <p>{reply.check}</p>}
              {references?.map((reference, index) => (
                <blockquote key={index}>
                  <small>{reference.kind === 'note' ? 'Your note' : 'Transcript'}</small>
                  {reference.startMs !== null && (
                    <button className="button lecture-time" onClick={() => jump(reference.startMs!)}>
                      {time(reference.startMs)}
                    </button>
                  )}
                  <p>{reference.text}</p>
                </blockquote>
              ))}
            </div>
          )}
          {tutorError && <p role="alert">{tutorError}</p>}
        </>
      )}
      <div className="lecture-actions">
        <button className="button" onClick={keepWatching}>
          Keep watching
        </button>
        <button className="button" onClick={close}>
          Done
        </button>
      </div>
    </>
  );
}

const CUES_PAGE = 100;
function TranscriptText({
  data,
  jump,
  anchor,
}: {
  data: LectureTranscript;
  jump?: (positionMs: number) => void;
  anchor?: number;
}) {
  const [page, setPage] = useState(() => {
    const start = anchor === undefined ? 0 : data.cues.findIndex((cue) => cue.endMs > anchor);
    return Math.floor(Math.max(0, start) / CUES_PAGE);
  });
  const total = Math.ceil(data.cues.length / CUES_PAGE);
  return (
    <section className="lecture-transcript" aria-label="Lecture transcript">
      <h3>{data.file.name}</h3>
      {data.text ? (
        <p className="lecture-transcript-text">{data.text}</p>
      ) : (
        <ol>
          {data.cues.slice(page * CUES_PAGE, (page + 1) * CUES_PAGE).map((cue, i) => (
            <li key={cue.startMs + ':' + i}>
              {jump ? (
                <button className="button lecture-time" onClick={() => jump(cue.startMs)}>
                  {time(cue.startMs)}
                </button>
              ) : (
                <time>{time(cue.startMs)}</time>
              )}
              <span>{cue.text}</span>
            </li>
          ))}
        </ol>
      )}
      {total > 1 && (
        <div className="lecture-actions">
          <button className="button" disabled={page === 0} onClick={() => setPage((n) => n - 1)}>
            Earlier captions
          </button>
          <span>
            Page {page + 1} of {total}
          </span>
          <button className="button" disabled={page + 1 === total} onClick={() => setPage((n) => n + 1)}>
            Later captions
          </button>
        </div>
      )}
    </section>
  );
}

export function CourseLectureTranscript({
  projectId,
  fileId,
  name,
  source,
  mode,
  active,
  close,
  tutor,
  onChange,
}: {
  projectId: string;
  fileId: string;
  name: string;
  source?: StudySource;
  mode: 'citation' | 'reader' | 'companion';
  active?: boolean;
  close: () => void;
  tutor?: LectureTutor;
  onChange?: () => void;
}) {
  const [loaded, setLoaded] = useState<{ transcript: LectureTranscript; lecture: ProjectFile | null } | null>(
    null,
  );
  const [error, setError] = useState('');
  const timing = source && timeLocator(source.locator);
  const anchor = timing ? timing.startMs : undefined;
  useEffect(() => {
    let live = true;
    setLoaded(null);
    setError('');
    void lectureApi
      .transcript(projectId, fileId)
      .then((value) => {
        if (live) setLoaded(value);
      })
      .catch((reason) => {
        if (live) setError(String(reason));
      });
    return () => {
      live = false;
    };
  }, [projectId, fileId]);

  const [openedAt, setOpenedAt] = useState<number | null>(anchor ?? null);
  let content: ReactNode;
  if (loaded?.lecture && openedAt !== null) {
    content = (
      <CourseLecture
        projectId={projectId}
        fileId={loaded.lecture.id}
        name={loaded.lecture.name}
        startMs={openedAt}
        source={source}
        close={close}
        active={active}
        tutor={tutor}
        onChange={onChange}
      />
    );
  } else {
    content = (
      <>
        {mode !== 'citation' && <LectureHeader name={name} close={close} />}
        {error && <p role="alert">{error}</p>}
        {!loaded && !error && <p role="status">Opening transcript…</p>}
        {source && (
          <blockquote className="course-source-quote">
            {anchor !== undefined && <b>{time(anchor)} </b>}
            {source.quote}
          </blockquote>
        )}
        {loaded && (
          <TranscriptText
            data={loaded.transcript}
            anchor={anchor}
            jump={loaded.lecture ? setOpenedAt : undefined}
          />
        )}
      </>
    );
  }
  return mode === 'citation' ? (
    <Dialog title={name} onClose={close} className="course-lecture-dialog">
      {content}
    </Dialog>
  ) : (
    <section className="course-lecture">{content}</section>
  );
}
