CREATE TABLE IF NOT EXISTS course_lessons (
    id TEXT PRIMARY KEY,
    project TEXT NOT NULL,
    concept TEXT NOT NULL COLLATE NOCASE,
    content TEXT NOT NULL,
    state TEXT NOT NULL,
    UNIQUE(project,concept),
    FOREIGN KEY (project,concept) REFERENCES concepts(project,name) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS course_lesson_rounds (
    id TEXT PRIMARY KEY,
    lesson TEXT NOT NULL REFERENCES course_lessons(id) ON DELETE CASCADE,
    progress TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS course_rounds_by_lesson ON course_lesson_rounds(lesson);
