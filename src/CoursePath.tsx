import { useState } from 'react';
import { knowledge, type Evidence } from './knowledge-api';
import { lesson, type CourseProgress } from './course-lesson-api';
import { backend } from './backend';
import { CourseCitation } from './CourseMaterials';
import { Icon } from './icons';

const stateText = {
  upcoming: 'Upcoming',
  learning: 'Learning',
  demonstrated: 'Demonstrated',
  retained: 'Retained',
  'review-due': 'Review due',
};
export function CoursePath({
  courseId,
  progress,
  review,
  onStudy,
  onLearn,
  onProgressChange,
}: {
  courseId: string;
  progress: CourseProgress;
  review: boolean;
  onStudy: (name: string, review: boolean) => void;
  onLearn: () => void;
  onProgressChange?: (value: CourseProgress) => void;
}) {
  const [detail, setDetail] = useState('');
  const [evidence, setEvidence] = useState<Evidence[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [nextPage, setNextPage] = useState<string | null>(null);
  const [flagging, setFlagging] = useState('');
  const [reason, setReason] = useState('');
  const inspect = async (name: string) => {
    setDetail(name);
    setEvidence([]);
    setNextPage(null);
    setLoading(true);
    setError('');
    setFlagging('');
    setReason('');
    try {
      const result = await knowledge.detail(courseId, name);
      setEvidence(result.evidence);
      setNextPage(result.nextEvidence);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };
  const older = async () => {
    if (!nextPage || loading) return;
    setLoading(true);
    setError('');
    try {
      const page = await knowledge.evidence(courseId, detail, nextPage);
      setEvidence((items) => [...items, ...page.items]);
      setNextPage(page.next);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };
  const flag = async (attemptId: string) => {
    if (!reason.trim() || loading) return;
    setLoading(true);
    setError('');
    try {
      await backend.invoke('course_flag_feedback', { courseId, attemptId, reason: reason.trim() });
      const [result, path] = await Promise.all([
        knowledge.detail(courseId, detail),
        lesson.progress(courseId),
      ]);
      const refreshed = result.evidence;
      let cursor = result.nextEvidence;
      while (cursor && refreshed.length < evidence.length) {
        const page = await knowledge.evidence(courseId, detail, cursor);
        refreshed.push(...page.items);
        cursor = page.next;
      }
      setEvidence(refreshed);
      setNextPage(cursor);
      onProgressChange?.(path);
      setFlagging('');
      setReason('');
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };
  const concepts = progress.concepts.filter((c) => !review || c.state === 'review-due');
  const upcoming = progress.concepts
    .map((c) => c.dueAt)
    .filter((d): d is number => !!d && d > Date.now())
    .sort((a, b) => a - b)[0];
  return (
    <section className="course-path">
      <h1>{review ? 'Review' : 'Progress'}</h1>
      {review && !concepts.length ? (
        <>
          <p>
            {upcoming
              ? 'Your next review is ' +
                new Date(upcoming).toLocaleDateString(undefined, { month: 'long', day: 'numeric' }) +
                '.'
              : 'No reviews due. Finish a practice question to begin building your review queue.'}
          </p>
          <button className="button" onClick={onLearn}>
            Back to Learn
          </button>
        </>
      ) : (
        <>
          {!review && (
            <p className="course-note">
              Independent attempts show what you can do. A fresh question after a delay checks what stuck.
            </p>
          )}
          {concepts.length === 0 && (
            <button className="button" onClick={onLearn}>
              Start your first lesson
            </button>
          )}
          <ol className="course-path-list">
            {concepts.map((c) => (
              <li key={c.name}>
                <div className="course-path-node" aria-hidden="true">
                  <Icon name={c.state === 'demonstrated' || c.state === 'retained' ? 'check' : 'right'} />
                </div>
                <div className="course-path-main">
                  <strong>{c.label ?? c.name}</strong>
                  <small>
                    {stateText[c.state]}
                    {c.attempts ? ' · ' + c.attempts + (c.attempts === 1 ? ' attempt' : ' attempts') : ''}
                  </small>
                </div>
                {c.attempts > 0 && !review && (
                  <button
                    className="button"
                    disabled={loading}
                    aria-label={'Evidence for ' + (c.label ?? c.name)}
                    onClick={() => void inspect(c.name)}
                  >
                    Evidence
                  </button>
                )}
                <button
                  className={'button' + (review ? ' primary' : '')}
                  onClick={() => onStudy(c.name, review || c.state === 'review-due')}
                >
                  {review ? 'Start review' : 'Study'}
                </button>
              </li>
            ))}
          </ol>
        </>
      )}
      {detail && (
        <section className="course-evidence" aria-label="Supporting evidence">
          <div className="course-split">
            <h2>{progress.concepts.find((c) => c.name === detail)?.label ?? detail}</h2>
            <button className="button" onClick={() => setDetail('')}>
              Close evidence
            </button>
          </div>
          {loading ? (
            <p role="status">Loading attempts…</p>
          ) : (
            evidence.map((e) => {
              const outcome = e.correction?.outcome || e.proposal?.outcome || e.outcome;
              return (
                <article key={e.id}>
                  <small>
                    {new Date(e.at).toLocaleDateString()} · {e.usedHint ? 'Assisted' : 'Independent'} ·{' '}
                    {e.challenge ? 'Needs checking' : outcome === 'ungraded' ? 'Uncertain' : outcome}
                  </small>
                  <h3>{e.question}</h3>
                  <blockquote>{e.firstAnswer}</blockquote>
                  {e.revision && <p>Revision · {e.revision}</p>}
                  {e.challenge && (
                    <p>
                      <strong>Your flag</strong> · {e.challenge}
                    </p>
                  )}
                  <p>
                    {e.challenge && <strong>Original assessment · {outcome}. </strong>}
                    {e.correction?.reason || e.proposal?.reason || e.reason}
                  </p>
                  {e.source && <CourseCitation projectId={courseId} source={e.source} />}
                  {!e.challenge &&
                    e.variant.startsWith('course:') &&
                    (e.proposal || e.outcome !== 'ungraded') &&
                    (flagging === e.id ? (
                      <form
                        onSubmit={(event) => {
                          event.preventDefault();
                          void flag(e.id);
                        }}
                      >
                        <label htmlFor="feedback-flag">What should be checked?</label>
                        <textarea
                          id="feedback-flag"
                          autoFocus
                          value={reason}
                          maxLength={600}
                          onChange={(event) => setReason(event.target.value)}
                        />
                        <div className="course-actions">
                          <button className="button primary" disabled={!reason.trim()}>
                            Save flag
                          </button>
                          <button
                            className="button"
                            type="button"
                            onClick={() => {
                              setFlagging('');
                              setReason('');
                            }}
                          >
                            Cancel
                          </button>
                        </div>
                      </form>
                    ) : (
                      <button
                        className="button"
                        onClick={() => {
                          setFlagging(e.id);
                          setReason('');
                        }}
                      >
                        Flag feedback
                      </button>
                    ))}
                </article>
              );
            })
          )}
          {nextPage && !loading && (
            <button className="button" onClick={() => void older()}>
              Show older attempts
            </button>
          )}
          {error && <p role="alert">{error}</p>}
        </section>
      )}
    </section>
  );
}
