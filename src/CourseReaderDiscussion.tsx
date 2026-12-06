import { createContext, useContext, useId, useState, type ReactNode } from 'react';
import { courseTutor, type ReadingQuestion, type TutorFollowup } from './course-tutor-api';
import { describeLocation, type StudySource } from './study-types';
import { Icon } from './icons';
import { TeachingText } from './TeachingText';
import type { TutorRequest } from './useCourseTutor';

interface Turn extends TutorFollowup {
  question: string;
}
interface Thread {
  turns: Turn[];
  draft: string;
  error: string;
  sending: boolean;
}
const empty: Thread = { turns: [], draft: '', error: '', sending: false };
interface ReadingRoom {
  threads: Record<string, Thread>;
  configured: boolean;
  pending: boolean;
  needsConsult: boolean;
  consult: () => Promise<void>;
  settings: () => void;
  setDraft: (key: string, text: string) => void;
  ask: (key: string, input: Omit<ReadingQuestion, 'previous'>) => void;
}
const ReadingContext = createContext<ReadingRoom | null>(null);

const noConsultation = () => Promise.resolve();
export function useCourseSourceConsult() {
  return useContext(ReadingContext)?.consult ?? noConsultation;
}

export function useCourseNeedsConsult() {
  return useContext(ReadingContext)?.needsConsult ?? false;
}

export function CourseReadingRoom({
  children,
  request,
  configured,
  pending,
  needsConsult = false,
  consult,
  settings,
}: {
  children: ReactNode;
  request: TutorRequest;
  configured: boolean;
  pending: boolean;
  needsConsult?: boolean;
  consult: () => Promise<void>;
  settings: () => void;
}) {
  // Reading exchanges live with the open course. They do not create attempts or change grades.
  const [threads, setThreads] = useState<Record<string, Thread>>({});
  function update(key: string, fn: (current: Thread) => Thread) {
    setThreads((old) => ({ ...old, [key]: fn(old[key] ?? empty) }));
  }
  async function ask(key: string, input: Omit<ReadingQuestion, 'previous'>) {
    const thread = threads[key] ?? empty;
    if (thread.sending || pending) return;
    const question = input.question.trim();
    if (!question) return;
    const previous = thread.turns.at(-1);
    update(key, (t) => ({ ...t, sending: true, error: '' }));
    try {
      const reply = await request((params) =>
        courseTutor.askSource({
          ...params,
          ...input,
          question,
          previous: previous ? { question: previous.question, text: previous.text } : undefined,
        }),
      );
      update(key, (t) => ({ ...t, draft: '', sending: false, turns: [...t.turns, { ...reply, question }] }));
    } catch (e) {
      update(key, (t) => ({ ...t, sending: false, error: String(e) }));
    }
  }
  return (
    <ReadingContext.Provider
      value={{
        threads,
        configured,
        pending,
        needsConsult,
        settings,
        consult,
        ask,
        setDraft: (key, text) => update(key, (t) => ({ ...t, draft: text, error: '' })),
      }}
    >
      {children}
    </ReadingContext.Provider>
  );
}

export function CourseReaderDiscussion({
  fileId,
  page,
  unit,
  selection,
  clearSelection,
  openSource,
  selectionRequired,
}: {
  fileId: string;
  page?: number;
  unit: string;
  selection: StudySource | null;
  clearSelection: () => void;
  selectionRequired: boolean;
  openSource: (s: StudySource) => void;
}) {
  const room = useContext(ReadingContext);
  const id = useId();
  if (!room) return null;
  const key = JSON.stringify([fileId, page ?? null]);
  const thread = room.threads[key] ?? empty;
  const label = page ? unit + ' ' + page : 'this file';
  const needsSelection = selectionRequired && !selection;
  const tooLong = !!selection && new TextEncoder().encode(selection.quote).length > 4000;
  return (
    <section className="course-reading-discussion" aria-label={'Discussion of ' + label}>
      <h3>Ask Melly</h3>
      {thread.turns.map((turn, i) => (
        <article key={i} className="course-reading-turn">
          <p className="course-reading-question">{turn.question}</p>
          <TeachingText text={turn.text} />
          <div className="course-material-actions">
            {turn.sources.map((s, i) => (
              <button className="button course-citation" type="button" key={i} onClick={() => openSource(s)}>
                <Icon name="file" />
                {describeLocation(s)}
              </button>
            ))}
          </div>
        </article>
      ))}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!tooLong && !needsSelection)
            room.ask(key, { fileId, page, selection: selection ?? undefined, question: thread.draft });
        }}
      >
        <label htmlFor={id}>{selection ? 'Question about this passage' : 'Question about ' + label}</label>
        {selection && (
          <div className="course-selected-passage">
            <blockquote>{selection.quote}</blockquote>
            <button
              type="button"
              className="icon-button"
              aria-label="Clear selected passage"
              onClick={clearSelection}
            >
              <Icon name="close" />
            </button>
          </div>
        )}
        {needsSelection && <p>Select text on the original page to ask about it.</p>}
        {tooLong && (
          <p role="alert">Select a shorter passage, or clear the selection to ask about {label}.</p>
        )}
        <textarea
          id={id}
          rows={2}
          autoFocus
          maxLength={1500}
          disabled={thread.sending}
          placeholder="Ask anything about this…"
          value={thread.draft}
          onChange={(e) => room.setDraft(key, e.target.value)}
        />
        {room.configured ? (
          <button
            className="button primary"
            type="submit"
            disabled={room.pending || thread.sending || tooLong || needsSelection || !thread.draft.trim()}
          >
            <Icon name="up" />
            {thread.sending ? 'Asking…' : 'Ask Melly'}
          </button>
        ) : (
          <button className="button primary" type="button" onClick={room.settings}>
            Choose a tutor
          </button>
        )}
      </form>
      {thread.error && <p role="alert">{thread.error}</p>}
    </section>
  );
}
