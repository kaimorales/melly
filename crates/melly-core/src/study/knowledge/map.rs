use super::*;
use rusqlite::{Row, types::Type};
use serde::de::DeserializeOwned;
use std::collections::HashSet;

pub(super) fn json<T: DeserializeOwned>(s: String) -> rusqlite::Result<T> {
    serde_json::from_str(&s)
        .map_err(|e| rusqlite::Error::FromSqlConversionFailure(0, Type::Text, Box::new(e)))
}
pub(super) fn edge(r: &Row<'_>) -> rusqlite::Result<ConceptEdge> {
    let relation: String = r.get(2)?;
    let relation = serde_json::from_value(serde_json::Value::String(relation))
        .map_err(|_| rusqlite::Error::InvalidQuery)?;
    Ok(ConceptEdge {
        from: r.get(0)?,
        to: r.get(1)?,
        relation,
        reason: r.get(3)?,
        suggested: r.get(4)?,
    })
}
const SEED: &[(&str, &str, &str)] = &[
    (
        "Dot product",
        "Attention weights",
        "Query–key dot products supply scores before softmax.",
    ),
    (
        "Value vectors",
        "Weighted sum",
        "Each attention weight scales a value vector in the sum.",
    ),
    (
        "Attention weights",
        "Self-attention",
        "Self-attention uses weights to mix token information.",
    ),
    (
        "Weighted sum",
        "Self-attention",
        "The attention output is a weighted sum of value vectors.",
    ),
];
pub(super) fn offer_neighbors(db: &Connection, p: &str, name: &str) -> Result<()> {
    if !SEED
        .iter()
        .any(|(a, b, _)| a.eq_ignore_ascii_case(name) || b.eq_ignore_ascii_case(name))
    {
        return Ok(());
    }
    let seen: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM concepts WHERE project=?1 AND name='Self-attention')",
        [p],
        |r| r.get(0),
    )?;
    if seen {
        return Ok(());
    }
    for (a, b, reason) in SEED {
        ensure_concept(db, p, a, false)?;
        ensure_concept(db, p, b, false)?;
        db.execute(
            "INSERT OR IGNORE INTO concept_edges VALUES(?1,?2,?3,'prerequisite',?4,1)",
            params![p, a, b, reason],
        )?;
    }
    Ok(())
}

// Only changes to evidence recalculate a concept. Opening a large map reads indexed summaries.
pub(in crate::study) fn recompute(db: &Connection, p: &str, name: &str) -> Result<()> {
    let mut stmt=db.prepare("SELECT at,json_extract(input,'$.variant'),json_extract(input,'$.usedHint'),
        json_extract(input,'$.basis'),json_extract(input,'$.outcome'),
        (SELECT json_extract(change,'$.proposal.outcome') FROM concept_amendments WHERE attempt=a.id AND json_type(change,'$.proposal')='object' ORDER BY rowid DESC LIMIT 1),
        (SELECT json_extract(change,'$.outcome') FROM concept_amendments WHERE attempt=a.id AND json_type(change,'$.outcome')='text' ORDER BY rowid DESC LIMIT 1),
        EXISTS(SELECT 1 FROM concept_amendments WHERE attempt=a.id AND json_type(change,'$.challenge')='text')
        FROM concept_attempts a WHERE project=?1 AND name=?2 ORDER BY at,rowid")?;
    let mut rows = stmt.query([p, name])?;
    let mut last = None;
    let mut state = "encountered";
    let mut seen = HashSet::<String>::new();
    let mut first_pass = None;
    let mut independent_success = false;
    while let Some(r) = rows.next()? {
        let at: i64 = r.get(0)?;
        last = Some(at);
        let variant: String = r.get(1)?;
        let hinted: bool = r.get(2)?;
        let basis: String = r.get(3)?;
        let outcome: String = r.get(4)?;
        let proposal: Option<String> = r.get(5)?;
        let correction: Option<String> = r.get(6)?;
        if r.get::<_, bool>(7)? {
            first_pass = None;
            independent_success = false;
            state = "learning";
            continue;
        }
        let lesson_stage = variant
            .strip_prefix("course:")
            .and_then(|v| v.split_once(':'))
            .map(|v| v.0);
        let new_example = seen.insert(variant.clone());
        let result = correction
            .as_ref()
            .or(proposal.as_ref())
            .unwrap_or(&outcome);
        // An explicitly reported gap is actionable. Self-confidence alone cannot establish a demonstration.
        let reported_gap = correction.is_some() && (result == "partial" || result == "incorrect");
        let assessed = basis != "self" || proposal.is_some() || reported_gap;
        if result == "ungraded" || !assessed {
            continue;
        }
        if result != "correct" {
            first_pass = None;
            independent_success = false;
            state = "learning";
            continue;
        }
        if hinted {
            if state == "encountered" {
                state = "learning";
            }
            continue;
        }
        if matches!(
            lesson_stage,
            Some("diagnostic" | "practice" | "exam-practice")
        ) {
            independent_success |= new_example;
            if state == "encountered" {
                state = "learning";
            }
            continue;
        }
        // An open response needs corroboration from another successful independent
        // question. A numeric worked check can establish application directly.
        if lesson_stage.is_some()
            && basis == "tutor"
            && !independent_success
            && first_pass.is_none()
        {
            independent_success = true;
            state = "learning";
            continue;
        }
        if let Some(first) = first_pass {
            if new_example && at - first >= 86_400_000 {
                state = "retained";
            }
        } else {
            first_pass = Some(at);
            state = "demonstrated";
        }
    }
    db.execute(
        "UPDATE concepts SET state=?1,last_attempt=?2 WHERE project=?3 AND name=?4",
        params![state, last, p, name],
    )?;
    Ok(())
}
const CONCEPT_FIELDS: &str = "c.name,c.state,c.last_attempt,(SELECT min(n.due_at) FROM concept_notes l JOIN study_notes n ON n.id=l.note WHERE l.project=c.project AND l.name=c.name)";
fn concept(r: &Row<'_>) -> rusqlite::Result<Concept> {
    let state = match r.get::<_, String>(1)?.as_str() {
        "unexplored" => LearningState::Unexplored,
        "encountered" => LearningState::Encountered,
        "learning" => LearningState::Learning,
        "demonstrated" => LearningState::Demonstrated,
        "retained" => LearningState::Retained,
        _ => return Err(rusqlite::Error::InvalidQuery),
    };
    Ok(Concept {
        name: r.get(0)?,
        state,
        last_attempt_at: r.get(2)?,
        due_at: r.get(3)?,
    })
}
impl Store {
    pub fn knowledge_map(&self, p: &str, focus: &str, query: &str) -> Result<Neighborhood> {
        self.ensure_active_project(p)?;
        bounded(query, 180, "Search")?;
        bounded(focus, 180, "Concept")?;
        let sql=format!("SELECT {CONCEPT_FIELDS} FROM concepts c WHERE c.project=?1
            AND (instr(lower(c.name),lower(?3))>0 OR ?3='')
            AND (?2='' OR c.name=?2 OR c.name IN (
               SELECT child FROM concept_edges WHERE project=?1 AND parent=?2 UNION ALL
               SELECT parent FROM concept_edges WHERE project=?1 AND child=?2))
            ORDER BY c.name=?2 COLLATE NOCASE DESC,c.last_attempt DESC,c.encountered DESC,c.name LIMIT 60");
        let concepts = self
            .conn
            .prepare(&sql)?
            .query_map([p, focus, query], concept)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let names = serde_json::to_string(&concepts.iter().map(|c| &c.name).collect::<Vec<_>>())?;
        let edges=self.conn.prepare("SELECT parent,child,relation,reason,suggested FROM concept_edges
            WHERE project=?1 AND parent IN (SELECT value FROM json_each(?2)) AND child IN (SELECT value FROM json_each(?2))
            ORDER BY suggested,parent,child,relation LIMIT 240")?.query_map([p,&names],edge)?.collect::<rusqlite::Result<_>>()?;
        let next = if focus.is_empty() && query.is_empty() && !concepts.is_empty() {
            super::next::next_concept(&self.conn, p, current_time())?
        } else {
            None
        };
        // The goal path has room for 32 concepts including its target. The diagram can
        // omit even a sole prerequisite when unrelated neighbors fill its display limit.
        let prerequisites = if focus.is_empty() || !query.is_empty() {
            Vec::new()
        } else {
            self.conn
                .prepare("SELECT parent FROM concept_edges WHERE project=?1 AND child=?2 AND relation='prerequisite' AND suggested=0 ORDER BY parent LIMIT 32")?
                .query_map([p, focus], |row| row.get(0))?
                .collect::<rusqlite::Result<_>>()?
        };
        Ok(Neighborhood {
            concepts,
            edges,
            next,
            prerequisites,
        })
    }
    pub fn knowledge_detail(&self, p: &str, name: &str) -> Result<ConceptDetail> {
        self.ensure_active_project(p)?;
        name_field(name)?;
        let concept = self
            .conn
            .query_row(
                &format!("SELECT {CONCEPT_FIELDS} FROM concepts c WHERE project=?1 AND name=?2"),
                [p, name],
                concept,
            )
            .optional()?
            .context("Concept unavailable in this project")?;
        let sources=self.conn.prepare("SELECT source FROM concept_sources WHERE project=?1 AND name=?2 ORDER BY rowid DESC LIMIT 40")?.query_map([p,name],|r|json(r.get(0)?))?.collect::<rusqlite::Result<_>>()?;
        let notes=self.conn.prepare("SELECT n.id,coalesce(nullif(n.question,''),substr(n.body,1,160)) FROM concept_notes c JOIN study_notes n ON n.id=c.note WHERE project=?1 AND name=?2 ORDER BY n.updated_at DESC LIMIT 40")?.query_map([p,name],|r|Ok(ConceptNote{id:r.get(0)?,title:r.get(1)?}))?.collect::<rusqlite::Result<_>>()?;
        let page = self.knowledge_evidence(p, name, None)?;
        Ok(ConceptDetail {
            concept,
            sources,
            notes,
            evidence: page.items,
            next_evidence: page.next,
        })
    }
    pub fn knowledge_evidence(
        &self,
        p: &str,
        name: &str,
        before: Option<&str>,
    ) -> Result<EvidencePage> {
        self.ensure_active_project(p)?;
        name_field(name)?;
        let (at, sequence) = if let Some(id) = before {
            valid_id(id)?;
            self.conn
                .query_row(
                    "SELECT at,rowid FROM concept_attempts WHERE project=?1 AND name=?2 AND id=?3",
                    [p, name, id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?
                .context("Earlier attempts unavailable in this concept")?
        } else {
            (i64::MAX, i64::MAX)
        };
        let mut evidence=self.conn.prepare("SELECT input,at FROM concept_attempts WHERE project=?1 AND name=?2 AND (at,rowid)<(?3,?4)
            ORDER BY at DESC,rowid DESC LIMIT 31")?.query_map(params![p,name,at,sequence],|r|Ok(Evidence{input:json(r.get(0)?)?,at:r.get(1)?,revision:None,correction:None,proposal:None,challenge:None}))?.collect::<rusqlite::Result<Vec<_>>>()?;
        let next = if evidence.len() > 30 {
            evidence.pop();
            evidence.last().map(|e| e.input.id.clone())
        } else {
            None
        };
        let mut amended = Vec::with_capacity(evidence.len());
        let mut changes = self.conn.prepare(
            "SELECT change FROM concept_amendments WHERE attempt=?1 ORDER BY rowid DESC",
        )?;
        for mut e in evidence {
            let mut rows = changes.query([&e.input.id])?;
            while let Some(r) = rows.next()? {
                let change: AssessmentUpdate = json(r.get(0)?)?;
                if e.challenge.is_none() {
                    e.challenge = change.challenge;
                }
                if e.revision.is_none() {
                    e.revision = change.revision;
                }
                if e.proposal.is_none() {
                    e.proposal = change.proposal;
                }
                if e.correction.is_none() {
                    e.correction = change
                        .outcome
                        .zip(change.reason)
                        .map(|(outcome, reason)| Correction { outcome, reason });
                }
                if e.revision.is_some()
                    && e.proposal.is_some()
                    && e.correction.is_some()
                    && e.challenge.is_some()
                {
                    break;
                }
            }
            amended.push(e);
        }
        Ok(EvidencePage {
            items: amended,
            next,
        })
    }
    pub fn knowledge_goal(&self, p: &str) -> Result<Option<String>> {
        self.ensure_active_project(p)?;
        Ok(self
            .conn
            .query_row(
                "SELECT name FROM knowledge_goals WHERE project=?1",
                [p],
                |r| r.get(0),
            )
            .optional()?)
    }
    pub fn knowledge_set_goal(&self, p: &str, name: Option<&str>) -> Result<()> {
        self.ensure_active_project(p)?;
        let tx = self.conn.unchecked_transaction()?;
        if let Some(n) = name {
            name_field(n)?;
            offer_neighbors(&tx, p, n)?;
            ensure_concept(&tx, p, n, false)?;
            tx.execute("INSERT INTO knowledge_goals VALUES(?1,?2) ON CONFLICT(project) DO UPDATE SET name=excluded.name",[p,n])?;
        } else {
            tx.execute("DELETE FROM knowledge_goals WHERE project=?1", [p])?;
        }
        tx.commit()?;
        Ok(())
    }
}
