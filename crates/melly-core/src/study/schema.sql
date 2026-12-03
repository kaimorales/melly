CREATE TABLE IF NOT EXISTS study_notes (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    source_kind TEXT NOT NULL CHECK (source_kind IN ('file', 'wiki')),
    source_id TEXT NOT NULL,
    locator TEXT NOT NULL,
    source_title TEXT NOT NULL,
    source_quote TEXT NOT NULL,
    body TEXT NOT NULL,
    question TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    due_at INTEGER,
    interval_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS study_notes_project ON study_notes(project_id, updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS study_notes_due ON study_notes(project_id, due_at, id) WHERE due_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS study_notes_source ON study_notes(project_id, source_kind, source_id, locator);
CREATE TABLE IF NOT EXISTS study_links (
    note_id TEXT NOT NULL REFERENCES study_notes(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('file', 'wiki')),
    source_id TEXT NOT NULL,
    locator TEXT NOT NULL,
    title TEXT NOT NULL,
    quote TEXT NOT NULL,
    PRIMARY KEY(note_id, kind, source_id, locator, quote)
);
CREATE INDEX IF NOT EXISTS study_links_source ON study_links(kind, source_id, locator);
CREATE TABLE IF NOT EXISTS study_attempts (
    id TEXT PRIMARY KEY,
    note_id TEXT NOT NULL REFERENCES study_notes(id) ON DELETE CASCADE,
    question TEXT NOT NULL,
    answer TEXT NOT NULL,
    rating TEXT NOT NULL CHECK (rating IN ('again','hard','good','easy')),
    used_hint INTEGER NOT NULL,
    reviewed_at INTEGER NOT NULL,
    next_due_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS study_attempts_note ON study_attempts(note_id, reviewed_at DESC);
