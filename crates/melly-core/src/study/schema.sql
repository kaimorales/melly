CREATE TABLE IF NOT EXISTS study_notes (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    source_kind TEXT CHECK (source_kind IN ('file', 'wiki')),
    source_id TEXT,
    locator TEXT,
    source_title TEXT,
    source_quote TEXT,
    body TEXT NOT NULL,
    question TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    due_at INTEGER,
    interval_ms INTEGER NOT NULL DEFAULT 0,
    CHECK ((source_kind IS NULL AND source_id IS NULL AND locator IS NULL AND source_title IS NULL AND source_quote IS NULL)
        OR (source_kind IS NOT NULL AND source_id IS NOT NULL AND locator IS NOT NULL AND source_title IS NOT NULL AND source_quote IS NOT NULL))
);
-- Keep only the generated ID so a delayed create retry cannot recreate a deleted note.
CREATE TABLE IF NOT EXISTS study_removed_notes (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE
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
    next_due_at INTEGER NOT NULL,
    context TEXT
);
CREATE INDEX IF NOT EXISTS study_attempts_note ON study_attempts(note_id, reviewed_at DESC);
CREATE VIRTUAL TABLE IF NOT EXISTS study_notes_fts USING fts5(
    body,question,source_title,source_quote, content='study_notes',content_rowid='rowid'
);
CREATE TRIGGER IF NOT EXISTS study_notes_ai AFTER INSERT ON study_notes BEGIN
    INSERT INTO study_notes_fts(rowid,body,question,source_title,source_quote)
        VALUES(new.rowid,new.body,new.question,new.source_title,new.source_quote);
END;
CREATE TRIGGER IF NOT EXISTS study_notes_ad AFTER DELETE ON study_notes BEGIN
    INSERT INTO study_notes_fts(study_notes_fts,rowid,body,question,source_title,source_quote)
        VALUES('delete',old.rowid,old.body,old.question,old.source_title,old.source_quote);
END;
CREATE TRIGGER IF NOT EXISTS study_notes_au AFTER UPDATE OF body,question ON study_notes BEGIN
    INSERT INTO study_notes_fts(study_notes_fts,rowid,body,question,source_title,source_quote)
        VALUES('delete',old.rowid,old.body,old.question,old.source_title,old.source_quote);
    INSERT INTO study_notes_fts(rowid,body,question,source_title,source_quote)
        VALUES(new.rowid,new.body,new.question,new.source_title,new.source_quote);
END;
CREATE TABLE IF NOT EXISTS study_attempt_drafts (
    note_id TEXT PRIMARY KEY REFERENCES study_notes(id) ON DELETE CASCADE,
    question TEXT NOT NULL, answer TEXT NOT NULL, used_hint INTEGER NOT NULL, context TEXT
);

CREATE TABLE IF NOT EXISTS study_memory (
    note TEXT PRIMARY KEY REFERENCES study_notes(id) ON DELETE CASCADE,
    stability REAL NOT NULL CHECK(stability>0),
    difficulty REAL NOT NULL CHECK(difficulty BETWEEN 1 AND 10),
    reviewed_at INTEGER NOT NULL
);
