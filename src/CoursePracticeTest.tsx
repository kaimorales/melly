import { useEffect, useRef, useState } from 'react';
import type { Course } from './course-api';
import { CourseCitation } from './CourseMaterials';
import {
  workspaceApi,
  type CourseQuizView,
  type QuizAnswerInput,
  type QuizQuestionView,
} from './course-workspace-api';
import { Icon } from './icons';
import { TeachingText } from './TeachingText';
import type { TutorRequest } from './useCourseTutor';
import './course-practice-test.css';

interface Props {
  course: Course;
  quiz: CourseQuizView;
  tutor: TutorRequest;
  configured: boolean;
  pending: boolean;
  onUpdate: (quiz: CourseQuizView) => void;
  onBack: () => void;
  onAskQuestion: (index: number, prompt: string, answer: string, feedback: string | null) => void;
  onNewTest: () => void;
  onRetestMissed?: () => void;
  onNewExam?: (count: number) => void;
  settings: () => void;
}

function examCountdown(examDate: string | null): string | null {
  if (!examDate) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(examDate.trim());
  if (!match) return null;
  const now = new Date();
  const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const targetUtc = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const days = Math.round((targetUtc - todayUtc) / 86400000);
  if (days < 0) return null;
  if (days === 0) return 'Exam today';
  return days === 1 ? '1 day until exam' : `${days} days until exam`;
}

function verdictMeta(verdict: QuizQuestionView['verdict']): { label: string; tone: string } {
  if (verdict === 'correct') return { label: 'Correct', tone: 'correct' };
  if (verdict === 'partial') return { label: 'Almost there', tone: 'partial' };
  return { label: 'Needs review', tone: 'incorrect' };
}

function toAnswerMap(questions: QuizQuestionView[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const question of questions) map[question.id] = question.answer;
  return map;
}

function isMultipleChoice(question: QuizQuestionView): boolean {
  return question.kind === 'mc' && Array.isArray(question.choices) && question.choices.length > 0;
}

function formatQuestionAnswer(question: QuizQuestionView): string {
  if (!isMultipleChoice(question)) return question.answer;
  const idx = /^[0-3]$/.test(question.answer.trim()) ? Number(question.answer.trim()) : NaN;
  const choice = !Number.isNaN(idx) ? question.choices?.[idx] : undefined;
  if (choice === undefined) return question.answer;
  return `${String.fromCharCode(65 + idx)}. ${choice}`;
}

export function CoursePracticeTest({
  course,
  quiz,
  tutor,
  configured,
  pending,
  onUpdate,
  onBack,
  onAskQuestion,
  onNewTest,
  onRetestMissed,
  onNewExam,
  settings,
}: Props) {
  const [answers, setAnswers] = useState<Record<string, string>>(() => toAnswerMap(quiz.questions));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const answersRef = useRef(answers);
  answersRef.current = answers;
  const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const printCleanupRef = useRef<(() => void) | null>(null);
  const lastSavedJson = useRef('');
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (draftTimer.current) {
        clearTimeout(draftTimer.current);
        draftTimer.current = null;
      }
      printCleanupRef.current?.();
      printCleanupRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (draftTimer.current) {
      clearTimeout(draftTimer.current);
      draftTimer.current = null;
    }
    const initial = toAnswerMap(quiz.questions);
    setAnswers(initial);
    answersRef.current = initial;
    lastSavedJson.current = JSON.stringify(
      quiz.questions.map((question) => ({ questionId: question.id, answer: question.answer })),
    );
    setError('');
  }, [quiz.id]);

  const toInputs = (map: Record<string, string>): QuizAnswerInput[] =>
    quiz.questions.map((question) => ({
      questionId: question.id,
      answer: map[question.id] ?? '',
    }));

  const saveDraft = async (map: Record<string, string>) => {
    if (quiz.gradedAt) return;
    const payload = toInputs(map);
    const json = JSON.stringify(payload);
    if (json === lastSavedJson.current) return;
    lastSavedJson.current = json;
    await workspaceApi.saveQuizDraft(course.id, quiz.id, payload);
  };

  const scheduleDraftSave = (map: Record<string, string>) => {
    if (quiz.gradedAt) return;
    if (draftTimer.current) clearTimeout(draftTimer.current);
    draftTimer.current = setTimeout(() => {
      draftTimer.current = null;
      void saveDraft(map).catch(() => {
        lastSavedJson.current = '';
      });
    }, 700);
  };

  const flushDraft = () => {
    if (quiz.gradedAt) return;
    if (draftTimer.current) {
      clearTimeout(draftTimer.current);
      draftTimer.current = null;
    }
    void saveDraft(answersRef.current).catch(() => {
      lastSavedJson.current = '';
    });
  };

  const revealHint = async (questionId: string) => {
    if (busy || pending || quiz.gradedAt) return;
    if (draftTimer.current) {
      clearTimeout(draftTimer.current);
      draftTimer.current = null;
    }
    setBusy(true);
    setError('');
    try {
      await saveDraft(answersRef.current).catch(() => {
        lastSavedJson.current = '';
      });
      const updated = await workspaceApi.quizHint(course.id, quiz.id, questionId);
      if (alive.current) onUpdate(updated);
    } catch (e) {
      if (alive.current) setError(String(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const gradeTest = async () => {
    if (busy || pending || quiz.gradedAt) return;
    if (draftTimer.current) {
      clearTimeout(draftTimer.current);
      draftTimer.current = null;
    }
    setBusy(true);
    setError('');
    try {
      const payload = toInputs(answersRef.current);
      const graded = await tutor((params) =>
        workspaceApi.gradeQuiz({ ...params, quizId: quiz.id, answers: payload }),
      );
      if (alive.current) onUpdate(graded);
    } catch (e) {
      if (alive.current) setError(String(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const printSheet = (mode: 'blank' | 'graded') => {
    printCleanupRef.current?.();
    const root = document.documentElement;
    root.dataset.printMode = mode;
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      delete root.dataset.printMode;
      window.removeEventListener('afterprint', cleanup);
      window.clearTimeout(fallbackTimer);
      if (printCleanupRef.current === cleanup) printCleanupRef.current = null;
    };
    const fallbackTimer = window.setTimeout(cleanup, 3000);
    printCleanupRef.current = cleanup;
    window.addEventListener('afterprint', cleanup, { once: true });
    window.print();
  };

  const graded = quiz.gradedAt != null;
  const correctCount = quiz.questions.filter((question) => question.verdict === 'correct').length;
  const missedCount = quiz.gradedAt
    ? quiz.questions.filter((question) => question.verdict !== 'correct').length
    : 0;
  const countdown = examCountdown(course.examDate);
  const createdLabel = new Date(quiz.createdAt).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  const locked = busy || pending;

  return (
    <section className="practice-test" aria-label={quiz.title}>
      <div className="practice-toolbar no-print">
        <button type="button" className="button" onClick={onBack}>
          Back
        </button>
        <div className="practice-toolbar-actions">
          <button type="button" className="button" onClick={() => printSheet('blank')}>
            <Icon name="printer" /> Blank PDF
          </button>
          {graded && (
            <button type="button" className="button" onClick={() => printSheet('graded')}>
              <Icon name="printer" /> Answer key PDF
            </button>
          )}
          <button type="button" className="button" disabled={locked} onClick={onNewTest}>
            5-question quiz
          </button>
          {onNewExam && (
            <button type="button" className="button" disabled={locked} onClick={() => onNewExam(10)}>
              10-question exam
            </button>
          )}
        </div>
      </div>

      <article className="practice-sheet">
        <header className="practice-sheet-header">
          <div className="practice-sheet-title">
            <small className="practice-course-name">{course.title}</small>
            <h1>{quiz.title}</h1>
            <small className="practice-sheet-meta">
              {createdLabel}
              {countdown ? ` · ${countdown}` : ''}
            </small>
          </div>
          <div className="practice-score" aria-label={graded ? 'Score' : 'Question count'}>
            {graded
              ? `${correctCount}/${quiz.questions.length}`
              : `${quiz.questions.length} ${quiz.questions.length === 1 ? 'question' : 'questions'}`}
          </div>
        </header>

        {missedCount > 0 && onRetestMissed && (
          <div className="practice-summary-actions no-print">
            <button
              type="button"
              className="button primary"
              disabled={locked}
              onClick={onRetestMissed}
            >
              Retest what I missed ({missedCount})
            </button>
          </div>
        )}

        <ol className="practice-questions">
          {quiz.questions.map((q, i) => {
            const verdict = verdictMeta(q.verdict);
            const mc = isMultipleChoice(q);
            const value = graded ? q.answer : (answers[q.id] ?? '');
            const chosenIdx = /^[0-3]$/.test(value.trim()) ? Number(value.trim()) : null;
            return (
              <li key={q.id} className="practice-question">
                <div className="practice-question-head">
                  <span className="practice-question-number">Question {i + 1}</span>
                  {graded && (
                    <span className={`practice-verdict practice-verdict-${verdict.tone}`}>
                      {verdict.label}
                    </span>
                  )}
                </div>

                <div className="practice-prompt">
                  <TeachingText text={q.prompt} />
                </div>

                {mc && q.choices && (
                  <div
                    className="practice-mc-list"
                    role="radiogroup"
                    aria-label={`Question ${i + 1} options`}
                  >
                    {q.choices.map((choice, idx) => {
                      const letter = String.fromCharCode(65 + idx);
                      const isSelected = chosenIdx === idx;
                      const isCorrect = graded && q.correctChoice === idx;
                      const isIncorrect =
                        graded &&
                        isSelected &&
                        (q.correctChoice != null ? q.correctChoice !== idx : q.verdict === 'incorrect');
                      const optionClasses = [
                        'practice-mc-option',
                        isSelected ? 'is-selected' : '',
                        isCorrect ? 'is-correct' : '',
                        isIncorrect ? 'is-incorrect' : '',
                      ]
                        .filter(Boolean)
                        .join(' ');
                      return (
                        <label key={idx} className={optionClasses}>
                          <input
                            type="radio"
                            name={`practice-q-${q.id}`}
                            value={String(idx)}
                            checked={isSelected}
                            disabled={graded}
                            onChange={() => {
                              if (graded) return;
                              const next = { ...answersRef.current, [q.id]: String(idx) };
                              setAnswers(next);
                              answersRef.current = next;
                              scheduleDraftSave(next);
                            }}
                          />
                          <span className="practice-mc-letter" aria-hidden="true">
                            {letter}
                          </span>
                          <span className="practice-mc-text">
                            <TeachingText text={choice} />
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}

                {!mc && (
                  <div className="practice-print-lines" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </div>
                )}

                {!graded ? (
                  <div className="practice-input-group">
                    {!mc && (
                      <div className="practice-answer-box">
                        <label className="practice-answer-label" htmlFor={`practice-q-${q.id}`}>
                          Your answer
                        </label>
                        <textarea
                          id={`practice-q-${q.id}`}
                          rows={4}
                          value={value}
                          placeholder="Write your answer…"
                          onChange={(event) => {
                            const next = { ...answersRef.current, [q.id]: event.target.value };
                            setAnswers(next);
                            answersRef.current = next;
                            scheduleDraftSave(next);
                          }}
                          onBlur={flushDraft}
                        />
                      </div>
                    )}
                    {q.hint ? (
                      <div className="practice-hint">
                        <small>Hint</small>
                        <TeachingText text={q.hint} />
                      </div>
                    ) : (
                      <div className="practice-question-tools no-print">
                        <button
                          type="button"
                          className="button quiet practice-hint-button"
                          disabled={locked}
                          onClick={() => void revealHint(q.id)}
                        >
                          Show hint
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="practice-review">
                    {!mc && (
                      <div className="practice-answer practice-answer-box">
                        <small>Your answer</small>
                        <p>{q.answer || 'No answer written'}</p>
                      </div>
                    )}
                    {q.feedback && (
                      <div className="practice-feedback">
                        <small>Feedback</small>
                        <TeachingText text={q.feedback} />
                      </div>
                    )}
                    <details className="practice-solution">
                      <summary>Worked answer</summary>
                      <TeachingText text={q.solution || ''} />
                    </details>
                    <div className="practice-question-tools no-print">
                      <button
                        type="button"
                        className="button"
                        onClick={() =>
                          onAskQuestion(i + 1, q.prompt, formatQuestionAnswer(q), q.feedback)
                        }
                      >
                        Ask Melly about #{i + 1}
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ol>

        {quiz.sources.length > 0 && (
          <footer className="practice-sources">
            <small>Sources</small>
            <div className="practice-source-list">
              {quiz.sources.map((source, index) => (
                <CourseCitation
                  key={source.id + source.locator + index}
                  projectId={course.id}
                  source={source}
                />
              ))}
            </div>
          </footer>
        )}

        {!graded && (
          <div className="practice-submit no-print">
            {configured ? (
              <button
                type="button"
                className="button primary"
                disabled={locked}
                onClick={() => void gradeTest()}
              >
                Grade my test
              </button>
            ) : (
              <button type="button" className="button" onClick={settings}>
                Choose a tutor
              </button>
            )}
          </div>
        )}

        {error && (
          <p className="course-error no-print" role="alert">
            {error}
          </p>
        )}
      </article>
    </section>
  );
}
