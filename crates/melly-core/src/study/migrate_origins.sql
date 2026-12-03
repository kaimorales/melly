-- SQLite requires rebuilding a table to make an existing NOT NULL column optional.
-- Child rows and IDs are restored in the same transaction, with foreign keys enabled.
CREATE TEMP TABLE old_study_notes AS SELECT * FROM study_notes ORDER BY rowid;
CREATE TEMP TABLE old_study_links AS SELECT * FROM study_links ORDER BY rowid;
CREATE TEMP TABLE old_study_attempts AS SELECT * FROM study_attempts ORDER BY rowid;
CREATE TEMP TABLE old_study_drafts AS SELECT * FROM study_attempt_drafts;
DROP TRIGGER study_notes_ai;
DROP TRIGGER study_notes_ad;
DROP TRIGGER study_notes_au;
DROP TABLE study_notes_fts;
DROP TABLE study_links;
DROP TABLE study_attempts;
DROP TABLE study_attempt_drafts;
DROP TABLE study_notes;
