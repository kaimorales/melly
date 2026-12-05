import { useEffect, useRef, useState } from 'react';
import { MarkdownAnswer } from './MarkdownAnswer';
import { CourseCitation } from './CourseMaterials';
import { lesson, type LessonView } from './course-lesson-api';
import { courseTutor } from './course-tutor-api';
import type { StudySource } from './study-types';
import type { TutorRequest } from './useCourseTutor';

const labels: Record<LessonView['stage'], string> = {
  diagnostic: 'Starting question',
  teach: 'Lesson',
  practice: 'Practice',
  transfer: 'Independent application',
  review: 'Spaced review',
  complete: 'Lesson complete',
};
function Prose({ text }: { text: string }) {
  return <MarkdownAnswer text={text} sources={[]} status="complete" onSource={() => {}} />;
}
function References({ projectId, sources }: { projectId: string; sources: StudySource[] }) {
  return (
    <div className="course-references">
      {sources.length ? (
        sources.map((s, i) => <CourseCitation key={s.id + s.locator + i} projectId={projectId} source={s} />)
      ) : (
        <small>From the model’s general knowledge</small>
      )}
    </div>
  );
}
interface Props {
  projectId: string;
  view: LessonView;
  update: (v: LessonView) => void;
  tutor: TutorRequest;
  modelBusy: boolean;
  review: () => void;
  finish: () => void;
}
export function CourseSession({ projectId, view, update, tutor, modelBusy, review, finish }: Props) {
  const [answer, setAnswer] = useState('');
  const [follow, setFollow] = useState('');
  const replies = view.followups;
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const locked = useRef(false);
  const alive = useRef(true);
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    setAnswer('');
    setError('');
    setFollow('');
  }, [view.id, view.exerciseId, view.stage]);
  const run = async (fn: () => Promise<void>) => {
    if (locked.current) return;
    locked.current = true;
    setWorking(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      if (alive.current) setError(String(e));
    } finally {
      locked.current = false;
      if (alive.current) setWorking(false);
    }
  };
  const nativeAction = (action: 'answer' | 'hint' | 'reveal' | 'continue' | 'revise', text?: string) =>
    lesson.action(projectId, view.id, view.exerciseId, action, text);
  const grade = async (v: LessonView) => {
    const graded = await tutor((params) =>
      courseTutor.grade({ ...params, sessionId: v.id, exerciseId: v.exerciseId }),
    );
    if (alive.current) update(graded);
  };
  const act = (action: 'answer' | 'hint' | 'reveal' | 'continue' | 'revise', text?: string) =>
    void run(async () => {
      const next = await nativeAction(action, text);
      if (!alive.current) return;
      update(next);
      if (action === 'answer' || action === 'revise') setAnswer('');
      if (action === 'answer' && next.needsGrade) await grade(next);
    });
  const busy = working || modelBusy;
  const committed = view.firstAnswer !== null;
  const readyToContinue = committed || view.solution !== null;
  const body = (
    <>
      {view.explanation && <Prose text={view.explanation} />}
      {view.workedExample && (
        <div className="course-example">
          <h3>Worked example</h3>
          <Prose text={view.workedExample} />
        </div>
      )}
    </>
  );
  const followup = (
    <div className="course-followup">
      {replies.map((r, i) => (
        <div className="course-exchange" key={i}>
          <div className="user-message">
            <h3>{r.question}</h3>
          </div>
          <Prose text={r.text} />
          <References projectId={projectId} sources={r.sources} />
        </div>
      ))}
      <form
        className="composer course-reply-composer"
        onSubmit={(e) => {
          e.preventDefault();
          const question = follow.trim();
          if (!question) return;
          void run(async () => {
            await tutor((params) => courseTutor.followup({ ...params, sessionId: view.id, question }));
            const fresh = await lesson.view(projectId, view.concept);
            if (alive.current && fresh) {
              update(fresh);
              setFollow('');
            }
          });
        }}
      >
        <label htmlFor="course-followup">Ask a follow-up</label>
        <textarea
          id="course-followup"
          rows={1}
          value={follow}
          maxLength={1500}
          onChange={(e) => setFollow(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (!busy && follow.trim()) e.currentTarget.form?.requestSubmit();
            }
          }}
          placeholder="Which step would you like to unpack?"
        />
        <div className="composer-controls">
          <button className="button primary" disabled={busy || !follow.trim()}>
            Ask
          </button>
        </div>
      </form>
    </div>
  );
  return (
    <article className="course-session" aria-label="Current lesson">
      <div className="course-section-label">{labels[view.stage]}</div>
      <h2>{view.concept}</h2>
      {view.stage === 'teach' ? (
        <>
          {body}
          <References projectId={projectId} sources={view.sources} />
          <div className="course-actions">
            <button className="button primary" disabled={busy} onClick={() => act('continue')}>
              Try it myself
            </button>
          </div>
          {followup}
        </>
      ) : view.stage === 'complete' ? (
        <>
          <p>
            {view.dueAt
              ? 'Scheduled for retrieval on ' +
                new Date(view.dueAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) +
                '.'
              : 'Your attempts are saved in Progress.'}
          </p>
          <div className="course-actions">
            {view.dueAt && view.dueAt <= Date.now() && (
              <button className="button primary" disabled={busy} onClick={review}>
                Start due review
              </button>
            )}
            <button className="button" onClick={finish}>
              See progress
            </button>
          </div>
        </>
      ) : (
        <>
          {view.question && (
            <div className="course-question">
              <Prose text={view.question} />
            </div>
          )}
          {committed && (
            <div className="user-message course-answer">
              <h3>Your first response</h3>
              <p>{view.firstAnswer || 'No response before help'}</p>
            </div>
          )}
          {view.hint && (
            <div className="course-example">
              <h3>Hint</h3>
              <Prose text={view.hint} />
            </div>
          )}
          {view.solution && (
            <div className="course-example">
              <h3>Worked answer</h3>
              <Prose text={view.solution} />
            </div>
          )}
          {view.feedback && (
            <div className="course-feedback">
              <h3>
                {(
                  {
                    correct: 'Correct',
                    partial: 'Partly there',
                    incorrect: 'Needs another try',
                    uncertain: 'Needs checking',
                  } as Record<string, string>
                )[view.verdict || ''] || 'Feedback'}
              </h3>
              <Prose text={view.feedback} />
            </div>
          )}
          {view.assisted && (
            <small className="course-note">
              Help used on this question. Independent evidence comes from a fresh question.
            </small>
          )}
          {view.revision && (
            <p className="user-message course-answer">
              <strong>Revised response</strong>
              <br />
              {view.revision}
            </p>
          )}
          {!committed && !view.solution && (
            <form
              className="composer course-reply-composer"
              onSubmit={(e) => {
                e.preventDefault();
                if (answer.trim()) act('answer', answer);
              }}
            >
              <label htmlFor="course-answer">Your response</label>
              <textarea
                ref={input}
                id="course-answer"
                rows={2}
                value={answer}
                maxLength={4000}
                onChange={(e) => setAnswer(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    if (!busy && answer.trim()) act('answer', answer);
                  }
                }}
              />
              <div className="composer-controls">
                {!view.hint && (
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={() => act('hint', answer.trim() ? answer : undefined)}
                  >
                    Get a hint
                  </button>
                )}
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => act('reveal', answer.trim() ? answer : undefined)}
                >
                  Show worked answer
                </button>
                <button className="button primary" disabled={busy || !answer.trim()}>
                  Check my answer
                </button>
              </div>
            </form>
          )}
          {readyToContinue && (
            <>
              <div className="course-actions">
                {view.needsGrade && (
                  <button className="button" disabled={busy} onClick={() => void run(() => grade(view))}>
                    Get feedback
                  </button>
                )}
                {committed && !view.solution && (
                  <button className="button" disabled={busy} onClick={() => act('reveal')}>
                    Show worked answer
                  </button>
                )}
                <button className="button primary" disabled={busy} onClick={() => act('continue')}>
                  {view.stage === 'diagnostic'
                    ? 'Continue lesson'
                    : view.stage === 'practice'
                      ? 'Try a fresh problem'
                      : 'Continue'}
                </button>
              </div>
              {view.assisted && (
                <details>
                  <summary>{committed ? 'Revise your explanation' : 'Explain it in your own words'}</summary>
                  <label htmlFor="course-revision">
                    {committed ? 'Revised response' : 'Your explanation after help'}
                  </label>
                  <textarea
                    id="course-revision"
                    maxLength={4000}
                    value={answer}
                    onChange={(e) => setAnswer(e.target.value)}
                  />
                  <button
                    className="button"
                    disabled={busy || !answer.trim()}
                    onClick={() => act(committed ? 'revise' : 'answer', answer)}
                  >
                    {committed ? 'Save revision' : 'Check my explanation'}
                  </button>
                </details>
              )}
              <References projectId={projectId} sources={view.sources} />
              {followup}
            </>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="course-error">
          {error}
        </p>
      )}
    </article>
  );
}
