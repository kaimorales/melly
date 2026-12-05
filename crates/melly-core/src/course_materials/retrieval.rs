use super::*;

/// Prefer the actual abstract to copyright, affiliation and cover lines when the
/// same indexed passage contains both. Return an exact substring for the reader.
pub(super) fn teaching_excerpt(text: &str) -> &str {
    for offset in std::iter::once(0).chain(text.match_indices('\n').map(|(index, _)| index + 1)) {
        let line = text[offset..].trim_start();
        let marker = line.get(..8).filter(|s| s.eq_ignore_ascii_case("abstract"));
        if marker.is_some()
            && line
                .get(8..)
                .is_some_and(|s| s.starts_with(|c: char| c.is_whitespace() || ".:—–-".contains(c)))
        {
            let body =
                line[8..].trim_start_matches(|c: char| c.is_whitespace() || ".:—–-".contains(c));
            if body.split_whitespace().take(10).count() == 10 {
                return body;
            }
        }
    }
    text.trim()
}

impl Store {
    fn representative_chunks(
        &self,
        file: &str,
        page: Option<u32>,
        query: &str,
    ) -> Result<Vec<String>> {
        // FTS can search all pages without loading the PDF; the overview samples the
        // opening pages in document order, preferring instructional prose to a cover.
        let mut ids = Vec::new();
        let terms = crate::storage::fts_query(query);
        if !terms.is_empty() {
            let mut search = self.conn.prepare("SELECT c.id FROM project_chunks_fts JOIN project_chunks c ON c.rowid=project_chunks_fts.rowid WHERE project_chunks_fts MATCH ?1 AND c.file_id=?2 AND (?3 IS NULL OR c.page=?3) ORDER BY bm25(project_chunks_fts), c.rowid LIMIT 2")?;
            ids.extend(
                search
                    .query_map(params![terms, file, page], |r| r.get(0))?
                    .collect::<rusqlite::Result<Vec<String>>>()?,
            );
        }
        let mut stmt=self.conn.prepare("SELECT id,page,content FROM project_chunks WHERE file_id=?1 AND (?2 IS NULL OR page=?2) ORDER BY rowid LIMIT 80")?;
        let mut ranked = Vec::new();
        for row in stmt.query_map(params![file, page], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<u32>>(1)?,
                r.get::<_, String>(2)?,
            ))
        })? {
            let (id, page, text) = row?;
            let excerpt = teaching_excerpt(&text);
            let words = excerpt.split_whitespace().take(90).count();
            if words == 0 {
                continue;
            }
            let lower = excerpt.to_lowercase();
            let front_matter = [
                "table of contents",
                "all rights reserved",
                "copyright ©",
                "isbn ",
            ]
            .iter()
            .any(|s| lower.contains(s));
            let mut score = if front_matter { 0 } else { 2 };
            score += if words >= 32 {
                3
            } else if words >= 12 {
                1
            } else {
                0
            };
            if excerpt.len() != text.trim().len() {
                score += 5;
            }
            if excerpt.contains(". ") || excerpt.contains(".\n") {
                score += 1;
            }
            ranked.push((score, id, page));
        }
        ranked.sort_by_key(|(score, ..)| std::cmp::Reverse(*score));
        let mut pages = HashSet::new();
        for (_, id, page) in &ranked {
            if ids.contains(id) {
                if let Some(p) = page {
                    pages.insert(*p);
                }
                continue;
            }
            if page.is_some_and(|p| !pages.insert(p)) {
                continue;
            }
            ids.push(id.clone());
            if ids.len() == 3 {
                return Ok(ids);
            }
        }
        for (_, id, _) in ranked {
            if !ids.contains(&id) {
                ids.push(id);
            }
            if ids.len() == 3 {
                break;
            }
        }
        Ok(ids)
    }

    pub fn course_file_access(&self, project: &str, id: &str) -> Result<()> {
        crate::projects::valid_id(id)?;
        ensure!(
            self.allowed_course_files(project)?.contains(id),
            "This material is outside the course or is excluded from lessons."
        );
        self.verify_project_file(&self.project_file(id)?)?;
        Ok(())
    }

    pub fn course_file_references(
        &self,
        project: &str,
        file_id: &str,
        page: Option<u32>,
        query: &str,
    ) -> Result<Vec<Source>> {
        crate::projects::valid_id(file_id)?;
        ensure!(
            query.len() <= 4096 && page != Some(0),
            "Invalid material selection"
        );
        let allowed = self.allowed_course_files(project)?;
        ensure!(
            allowed.contains(file_id),
            "This material is outside the course or is excluded from lessons."
        );
        let file = self.project_file(file_id)?;
        self.verify_project_file(&file)?;
        let ids = self.representative_chunks(file_id, page, query)?;
        ensure!(
            !ids.is_empty(),
            "No readable text was indexed for this selection. Choose another page or add a text excerpt."
        );
        ids.iter()
            .map(|id| self.resolve_course_chunk(project, &format!("file:{id}"), &allowed))
            .collect()
    }

    pub(super) fn course_overview_references(
        &self,
        project: &str,
        allowed: &HashSet<String>,
    ) -> Result<Vec<Source>> {
        let mut files = self.course_materials(project)?;
        files.retain(|m| allowed.contains(&m.file.id) && m.indexed_passages > 0);
        files.sort_by_key(|m| match m.details.role {
            MaterialRole::Syllabus => 0,
            MaterialRole::Slides => 1,
            MaterialRole::Notes => 2,
            _ => 3,
        });
        let mut groups = Vec::new();
        for m in files {
            if self.verify_project_file(&m.file).is_err() {
                continue;
            }
            let references = self.representative_chunks(&m.file.id, None, "")?;
            if !references.is_empty() {
                groups.push(references);
            }
            if groups.len() >= 5 {
                break;
            }
        }
        let mut refs = Vec::new();
        for index in 0..3 {
            for group in &groups {
                if let Some(id) = group.get(index) {
                    refs.push(self.resolve_course_chunk(
                        project,
                        &format!("file:{id}"),
                        allowed,
                    )?);
                }
                if refs.len() >= 5 {
                    return Ok(refs);
                }
            }
        }
        Ok(refs)
    }
}
