CREATE TABLE IF NOT EXISTS concepts (
    project TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    name TEXT NOT NULL COLLATE NOCASE,
    encountered INTEGER NOT NULL DEFAULT 0,
    state TEXT NOT NULL DEFAULT 'unexplored',
    last_attempt INTEGER,
    PRIMARY KEY(project, name)
);
CREATE TABLE IF NOT EXISTS concept_edges (
    project TEXT NOT NULL,
    parent TEXT NOT NULL COLLATE NOCASE,
    child TEXT NOT NULL COLLATE NOCASE,
    relation TEXT NOT NULL,
    reason TEXT NOT NULL,
    suggested INTEGER NOT NULL,
    PRIMARY KEY(project, parent, child, relation),
    FOREIGN KEY(project,parent) REFERENCES concepts(project,name) ON DELETE CASCADE,
    FOREIGN KEY(project,child) REFERENCES concepts(project,name) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS concept_edges_child ON concept_edges(project,child);
CREATE INDEX IF NOT EXISTS concept_prerequisites ON concept_edges(project,child,parent)
    WHERE relation='prerequisite' AND suggested=0;
CREATE TABLE IF NOT EXISTS concept_sources (
    project TEXT NOT NULL,
    name TEXT NOT NULL COLLATE NOCASE,
    source TEXT NOT NULL,
    PRIMARY KEY(project,name,source),
    FOREIGN KEY(project,name) REFERENCES concepts(project,name) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS concept_notes (
    project TEXT NOT NULL,
    name TEXT NOT NULL COLLATE NOCASE,
    note TEXT NOT NULL REFERENCES study_notes(id) ON DELETE CASCADE,
    PRIMARY KEY(project,name,note),
    FOREIGN KEY(project,name) REFERENCES concepts(project,name) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS concept_notes_note ON concept_notes(note);
CREATE TABLE IF NOT EXISTS concept_attempts (
    id TEXT PRIMARY KEY,
    project TEXT NOT NULL,
    name TEXT NOT NULL COLLATE NOCASE,
    at INTEGER NOT NULL,
    input TEXT NOT NULL,
    FOREIGN KEY(project,name) REFERENCES concepts(project,name) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS concept_attempts_recent ON concept_attempts(project,name,at DESC);
CREATE TABLE IF NOT EXISTS concept_amendments (
    attempt TEXT NOT NULL REFERENCES concept_attempts(id) ON DELETE CASCADE,
    at INTEGER NOT NULL,
    change TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS concept_amendments_attempt ON concept_amendments(attempt);
CREATE TABLE IF NOT EXISTS knowledge_goals (
    project TEXT PRIMARY KEY,
    name TEXT NOT NULL COLLATE NOCASE,
    FOREIGN KEY(project,name) REFERENCES concepts(project,name) ON DELETE CASCADE
);
