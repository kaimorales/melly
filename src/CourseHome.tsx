import type { Course } from './course-api';
import type { ActivityDay, ClassSummary, CourseOverview } from './course-workspace-api';
import { Icon } from './icons';

function examBadge(days: number | null): string | null {
  if (days === null) return null;
  if (days === 0) return 'Exam today';
  if (days > 0) return days === 1 ? 'Exam in 1 day' : `Exam in ${days} days`;
  return 'Exam passed';
}

function activityLevel(count: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0) return 0;
  if (count === 1) return 1;
  if (count <= 3) return 2;
  if (count <= 6) return 3;
  return 4;
}

function formatActivityDate(isoDate: string): string {
  const date = new Date(isoDate + 'T12:00:00');
  if (Number.isNaN(date.getTime())) return isoDate;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function monthLabels(activity: ActivityDay[]): Array<{ col: number; label: string }> {
  const labels: Array<{ col: number; label: string }> = [];
  const totalCols = Math.ceil(activity.length / 7);
  let lastMonth = -1;
  for (let col = 0; col < totalCols; col += 1) {
    const day = activity[col * 7];
    if (!day) continue;
    const date = new Date(day.date + 'T12:00:00');
    if (Number.isNaN(date.getTime())) continue;
    const month = date.getMonth();
    if (month !== lastMonth) {
      // Skip an immediate label on column 1 if column 0 already placed a month label.
      if (labels.length > 0 && col - labels[labels.length - 1].col < 2) {
        labels[labels.length - 1] = {
          col,
          label: date.toLocaleDateString(undefined, { month: 'short' }),
        };
      } else {
        labels.push({
          col,
          label: date.toLocaleDateString(undefined, { month: 'short' }),
        });
      }
      lastMonth = month;
    }
  }
  return labels;
}

function pickWarmupClass(classes: ClassSummary[]): ClassSummary | null {
  const eligible = classes.filter(
    (c) =>
      (c.daysUntilExam !== null && c.daysUntilExam >= 0) ||
      c.dueCount > 0 ||
      c.totalTopics > 0 ||
      c.fileCount > 0,
  );
  if (eligible.length === 0) return null;
  const sorted = [...eligible].sort((a, b) => {
    const aExam = a.daysUntilExam !== null && a.daysUntilExam >= 0;
    const bExam = b.daysUntilExam !== null && b.daysUntilExam >= 0;
    if (aExam !== bExam) return aExam ? -1 : 1;
    if (aExam && bExam && a.daysUntilExam !== b.daysUntilExam) {
      return a.daysUntilExam! - b.daysUntilExam!;
    }
    const aDue = a.dueCount > 0;
    const bDue = b.dueCount > 0;
    if (aDue !== bDue) return aDue ? -1 : 1;
    if (a.dueCount !== b.dueCount) return b.dueCount - a.dueCount;
    const aContent = a.totalTopics > 0 || a.fileCount > 0;
    const bContent = b.totalTopics > 0 || b.fileCount > 0;
    if (aContent !== bContent) return aContent ? -1 : 1;
    return b.totalTopics + b.fileCount - (a.totalTopics + a.fileCount);
  });
  return sorted[0];
}

function formatWarmupMeta(c: ClassSummary): string {
  const parts: string[] = [];
  const exam = examBadge(c.daysUntilExam);
  if (c.daysUntilExam !== null && c.daysUntilExam >= 0 && exam) {
    parts.push(exam);
  }
  if (c.dueCount > 0) {
    parts.push(`${c.dueCount} due`);
  }
  if (parts.length === 0 && c.nextTopicLabel) {
    parts.push(`Up next: ${c.nextTopicLabel}`);
  }
  if (parts.length === 0) {
    parts.push('5-question daily warmup');
  }
  return parts.join(' · ');
}

export function CourseHome({
  overview,
  loading,
  busy,
  configured,
  onAddClass,
  onOpenClass,
  onStartWarmup,
  onAddFiles,
}: {
  overview: CourseOverview | null;
  loading: boolean;
  busy: boolean;
  configured: boolean;
  onAddClass: () => void;
  onOpenClass: (course: Course, target?: 'hub' | 'roadmap' | 'files') => void;
  onStartWarmup: (course: Course) => void;
  onAddFiles: () => void;
}) {
  const activity = overview?.activity.slice(-112) ?? [];
  const activeDays = overview?.activeDays ?? activity.filter((d) => d.count > 0).length;
  const streakDays = overview?.streakDays ?? 0;
  const months = monthLabels(activity);
  const classes = overview?.classes ?? [];
  const warmupClass = pickWarmupClass(classes);
  const warmupMeta = warmupClass ? formatWarmupMeta(warmupClass) : '';

  return (
    <div className="course-scroll">
      <main className="course-page course-home-page" aria-label="Home">
        <div className="home-header">
          <h1>Home</h1>
          <button type="button" className="button" disabled={busy} onClick={onAddClass}>
            <Icon name="plus" /> New class
          </button>
        </div>

        {loading && !overview ? (
          <p className="course-note" role="status">
            Loading…
          </p>
        ) : (
          <>
            {activity.length > 0 && (
              <section className="activity-card" aria-label="Study activity">
                <div className="activity-card-header">
                  <h2>Study activity</h2>
                  <span className="activity-summary">
                    {activeDays} active {activeDays === 1 ? 'day' : 'days'}
                    {streakDays > 0 ? ' · ' + streakDays + '-day streak' : ''}
                  </span>
                </div>
                <div className="activity-months" aria-hidden="true">
                  {months.map((m) => (
                    <span key={m.col + m.label} style={{ gridColumnStart: m.col + 1 }}>
                      {m.label}
                    </span>
                  ))}
                </div>
                <div className="activity-grid" role="img" aria-label="16-week study activity calendar">
                  {activity.map((day) => {
                    const level = activityLevel(day.count);
                    const formattedDate = formatActivityDate(day.date);
                    const label =
                      formattedDate +
                      ' · ' +
                      day.count +
                      (day.count === 1 ? ' study activity' : ' study activities');
                    return (
                      <span
                        key={day.date}
                        className="activity-cell"
                        data-level={level}
                        title={label}
                        aria-label={label}
                      />
                    );
                  })}
                </div>
              </section>
            )}

            {warmupClass && (
              <section className="home-warmup" aria-label="Daily warmup">
                <div className="home-warmup-copy">
                  <span className="course-section-label">Daily warmup</span>
                  <strong>
                    {warmupClass.course.title} · {warmupMeta}
                  </strong>
                </div>
                <button
                  type="button"
                  className="button primary"
                  disabled={busy}
                  onClick={() => onStartWarmup(warmupClass.course)}
                >
                  Start warmup
                </button>
              </section>
            )}

            {overview && classes.length === 0 ? (
              <section className="home-empty" aria-label="Get started">
                <p>Add a class or drop a PDF, slides, or lecture notes here to get started.</p>
                {!configured && (
                  <p className="course-note">
                    Choose a study tutor in Settings when you’re ready to chat or take practice tests.
                  </p>
                )}
                <div className="home-empty-actions">
                  <button type="button" className="button primary" disabled={busy} onClick={onAddClass}>
                    <Icon name="plus" /> Add a class
                  </button>
                  <button type="button" className="button" disabled={busy} onClick={onAddFiles}>
                    Add files…
                  </button>
                </div>
              </section>
            ) : (
              classes.length > 0 && (
                <section aria-label="Your classes">
                  <h2 className="home-classes-heading">Your classes</h2>
                  <div className="home-class-list">
                    {classes.map((c) => {
                      const badge = examBadge(c.daysUntilExam);
                      const masteredPct =
                        c.totalTopics > 0 ? Math.min(100, (c.masteredTopics / c.totalTopics) * 100) : 0;
                      const practicedPct =
                        c.totalTopics > 0
                          ? Math.min(100 - masteredPct, (Math.max(0, c.practicedTopics) / c.totalTopics) * 100)
                          : 0;
                      const statusParts: string[] = [
                        c.totalTopics
                          ? `${c.masteredTopics} / ${c.totalTopics} mastered`
                          : `${c.fileCount} ${c.fileCount === 1 ? 'file' : 'files'}`,
                      ];
                      if (c.dueCount > 0) statusParts.push(`${c.dueCount} due`);
                      if (c.nextTopicLabel) statusParts.push(`Up next: ${c.nextTopicLabel}`);

                      return (
                        <div key={c.course.id} className="home-class-row">
                          <button
                            type="button"
                            className="home-class-main"
                            onClick={() => onOpenClass(c.course, 'hub')}
                          >
                            <div className="home-class-top">
                              <span className="home-class-title">{c.course.title}</span>
                              {badge && <span className="home-exam-badge">{badge}</span>}
                            </div>
                            {c.totalTopics > 0 && (
                              <div className="home-progress-track" aria-hidden="true">
                                {masteredPct > 0 && (
                                  <span
                                    className="home-progress-mastered"
                                    style={{ width: `${masteredPct}%` }}
                                  />
                                )}
                                {practicedPct > 0 && (
                                  <span
                                    className="home-progress-practiced"
                                    style={{ width: `${practicedPct}%` }}
                                  />
                                )}
                              </div>
                            )}
                            <span className="home-class-meta">{statusParts.join(' · ')}</span>
                          </button>
                          <button
                            type="button"
                            className="button quiet"
                            onClick={() => onOpenClass(c.course, 'roadmap')}
                          >
                            Roadmap
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )
            )}
          </>
        )}
      </main>
    </div>
  );
}
