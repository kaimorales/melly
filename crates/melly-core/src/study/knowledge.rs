//! Project-scoped concepts and source-grounded learning evidence. Original answers are immutable.
use super::{StudySource, bounded, current_time, notes::check_source};
use crate::{projects::valid_id, storage::Store};
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

pub(super) mod map;
mod next;
pub(crate) mod portable;
pub(crate) mod references;
#[cfg(test)]
mod tests;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Outcome {
    Correct,
    Partial,
    Incorrect,
    Ungraded,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Basis {
    Worked,
    Tutor,
    #[serde(rename = "self")]
    SelfRated,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Assessment {
    pub id: String,
    pub concept: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<StudySource>,
    pub question: String,
    pub criterion: String,
    pub first_answer: String,
    pub used_hint: bool,
    pub variant: String,
    pub outcome: Outcome,
    pub basis: Basis,
    pub reason: String,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssessmentUpdate {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub challenge: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revision: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outcome: Option<Outcome>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proposal: Option<Correction>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Correction {
    pub outcome: Outcome,
    pub reason: String,
}
#[derive(Debug, Serialize)]
pub struct Evidence {
    #[serde(flatten)]
    pub input: Assessment,
    pub at: i64,
    pub revision: Option<String>,
    pub correction: Option<Correction>,
    pub proposal: Option<Correction>,
    pub challenge: Option<String>,
}
#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Relation {
    Prerequisite,
    PartOf,
    Related,
    ApplicationOf,
}
impl Relation {
    fn key(&self) -> &'static str {
        match self {
            Self::Prerequisite => "prerequisite",
            Self::PartOf => "part-of",
            Self::Related => "related",
            Self::ApplicationOf => "application-of",
        }
    }
}
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConceptEdge {
    pub from: String,
    pub to: String,
    pub relation: Relation,
    pub reason: String,
    pub suggested: bool,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Concept {
    pub name: String,
    pub state: LearningState,
    pub due_at: Option<i64>,
    pub last_attempt_at: Option<i64>,
}
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LearningState {
    Unexplored,
    Encountered,
    Learning,
    Demonstrated,
    Retained,
}
#[derive(Debug, Serialize)]
pub struct Neighborhood {
    pub next: Option<next::NextConcept>,
    pub concepts: Vec<Concept>,
    pub edges: Vec<ConceptEdge>,
    pub prerequisites: Vec<String>,
}
#[derive(Debug, Serialize)]
pub struct ConceptNote {
    pub id: String,
    pub title: String,
}
#[derive(Debug, Serialize)]
pub struct EvidencePage {
    pub items: Vec<Evidence>,
    pub next: Option<String>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConceptDetail {
    pub concept: Concept,
    pub sources: Vec<StudySource>,
    pub notes: Vec<ConceptNote>,
    pub evidence: Vec<Evidence>,
    pub next_evidence: Option<String>,
}

fn text_field(value: &str, max: usize, label: &str) -> Result<()> {
    bounded(value, max, label)?;
    ensure!(!value.trim().is_empty(), "{label} cannot be empty");
    Ok(())
}
fn name_field(name: &str) -> Result<()> {
    text_field(name, 180, "Concept")?;
    ensure!(
        name.trim() == name && !name.chars().any(char::is_control),
        "Invalid concept name"
    );
    Ok(())
}
impl Assessment {
    fn validate(&self) -> Result<()> {
        valid_id(&self.id)?;
        name_field(&self.concept)?;
        if let Some(source) = &self.source {
            super::notes::validate_snapshot(source)?;
        }
        text_field(&self.question, 2048, "Question")?;
        text_field(&self.criterion, 4096, "Criterion")?;
        text_field(&self.first_answer, 16384, "First answer")?;
        text_field(&self.variant, 512, "Example identifier")?;
        text_field(&self.reason, 4096, "Assessment reason")
    }
}
impl AssessmentUpdate {
    fn validate(&self) -> Result<()> {
        if let Some(reason) = &self.challenge {
            ensure!(
                self.revision.is_none()
                    && self.outcome.is_none()
                    && self.reason.is_none()
                    && self.proposal.is_none(),
                "A feedback flag can only record a reason"
            );
            return text_field(reason, 600, "Feedback flag");
        }
        ensure!(
            self.revision.is_some() || self.outcome.is_some() || self.proposal.is_some(),
            "Write a revision or change the assessment"
        );
        ensure!(
            self.outcome.is_some() == self.reason.is_some(),
            "An assessment correction needs a reason"
        );
        if let Some(p) = &self.proposal {
            text_field(&p.reason, 4096, "Tutor feedback")?;
        }
        if let Some(s) = &self.revision {
            text_field(s, 16384, "Revision")?;
        }
        if let Some(s) = &self.reason {
            text_field(s, 4096, "Reason")?;
        }
        Ok(())
    }
}
impl ConceptEdge {
    fn validate(&self) -> Result<()> {
        name_field(&self.from)?;
        name_field(&self.to)?;
        ensure!(
            !self.from.eq_ignore_ascii_case(&self.to),
            "Choose two different concepts"
        );
        text_field(&self.reason, 2048, "Connection reason")
    }
}
pub(super) fn ensure_concept(
    db: &Connection,
    project: &str,
    name: &str,
    encountered: bool,
) -> Result<()> {
    db.execute("INSERT INTO concepts(project,name,encountered,state) VALUES(?1,?2,?3,CASE WHEN ?3 THEN 'encountered' ELSE 'unexplored' END)
        ON CONFLICT(project,name) DO UPDATE SET encountered=1,state=CASE WHEN concepts.state='unexplored' THEN 'encountered' ELSE concepts.state END WHERE excluded.encountered=1 AND concepts.encountered=0",
        params![project,name,encountered])?;
    Ok(())
}
pub(super) fn attach(
    db: &Connection,
    project: &str,
    name: &str,
    source: &StudySource,
) -> Result<()> {
    db.execute(
        "INSERT OR IGNORE INTO concept_sources(project,name,source) VALUES(?1,?2,?3)",
        params![project, name, serde_json::to_string(source)?],
    )?;
    Ok(())
}
impl Store {
    pub fn knowledge_encounter(
        &self,
        project: &str,
        name: &str,
        source: Option<&StudySource>,
        note: Option<&str>,
    ) -> Result<()> {
        self.ensure_active_project(project)?;
        name_field(name)?;
        let tx = self.conn.unchecked_transaction()?;
        if let Some(s) = source {
            check_source(self, project, s)?;
        }
        if let Some(id) = note {
            self.study_note(project, id)?;
        }
        map::offer_neighbors(&tx, project, name)?;
        ensure_concept(&tx, project, name, true)?;
        if let Some(s) = source {
            attach(&tx, project, name, s)?;
        }
        if let Some(id) = note {
            tx.execute(
                "INSERT OR IGNORE INTO concept_notes(project,name,note) VALUES(?1,?2,?3)",
                params![project, name, id],
            )?;
        }
        tx.commit()?;
        Ok(())
    }
    pub fn knowledge_record(&self, project: &str, input: &Assessment) -> Result<()> {
        self.record_at(project, input, current_time())
    }
    fn record_at(&self, project: &str, input: &Assessment, at: i64) -> Result<()> {
        self.ensure_active_project(project)?;
        let tx = self.conn.unchecked_transaction()?;
        Self::record_assessment(&tx, project, input, at, || {
            input
                .source
                .as_ref()
                .map_or(Ok(()), |source| check_source(self, project, source))
        })?;
        tx.commit()?;
        Ok(())
    }
    pub(super) fn record_assessment(
        tx: &Connection,
        project: &str,
        input: &Assessment,
        at: i64,
        verify_new_source: impl FnOnce() -> Result<()>,
    ) -> Result<()> {
        input.validate()?;
        let serialized = serde_json::to_string(input)?;

        let stored: Option<(String, String)> = tx
            .query_row(
                "SELECT project,input FROM concept_attempts WHERE id=?1",
                [&input.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some((owner, first)) = stored {
            ensure!(
                owner == project && first == serialized,
                "This first attempt was already recorded"
            );
            return Ok(());
        }

        verify_new_source()?;
        map::offer_neighbors(tx, project, &input.concept)?;
        ensure_concept(tx, project, &input.concept, true)?;
        if let Some(source) = &input.source {
            attach(tx, project, &input.concept, source)?;
        }
        tx.execute(
            "INSERT INTO concept_attempts(id,project,name,at,input) VALUES(?1,?2,?3,?4,?5)",
            params![input.id, project, input.concept, at, serialized],
        )?;
        map::recompute(tx, project, &input.concept)?;

        Ok(())
    }
    pub fn knowledge_update(
        &self,
        project: &str,
        id: &str,
        change: &AssessmentUpdate,
    ) -> Result<()> {
        self.ensure_active_project(project)?;
        ensure!(
            change.challenge.is_none(),
            "Flag feedback from its course evidence"
        );
        change.validate()?;
        let tx = self.conn.unchecked_transaction()?;
        let name: String = tx
            .query_row(
                "SELECT name FROM concept_attempts WHERE project=?1 AND id=?2",
                [project, id],
                |r| r.get(0),
            )
            .optional()?
            .context("Attempt unavailable in this project")?;
        let encoded = serde_json::to_string(change)?;
        let inserted=tx.execute("INSERT INTO concept_amendments(attempt,at,change) SELECT ?1,?2,?3
            WHERE (SELECT change FROM concept_amendments WHERE attempt=?1 ORDER BY rowid DESC LIMIT 1) IS NOT ?3",params![id,current_time(),encoded])?;
        if inserted > 0 && (change.outcome.is_some() || change.proposal.is_some()) {
            map::recompute(&tx, project, &name)?;
        }
        tx.commit()?;
        Ok(())
    }
    pub fn knowledge_connect(&self, project: &str, edge: &ConceptEdge) -> Result<()> {
        self.ensure_active_project(project)?;
        edge.validate()?;
        let tx = self.conn.unchecked_transaction()?;
        if edge.relation == Relation::Prerequisite && !edge.suggested {
            let cycle:bool=tx.query_row("WITH RECURSIVE paths(node) AS (
                SELECT ?2 COLLATE NOCASE UNION SELECT child FROM concept_edges JOIN paths ON parent=node
                WHERE project=?1 AND relation='prerequisite' AND NOT suggested)
                SELECT EXISTS(SELECT 1 FROM paths WHERE node=?3 COLLATE NOCASE)",params![project,edge.to,edge.from],|r|r.get(0))?;
            ensure!(!cycle, "This prerequisite would create a cycle");
        }
        ensure_concept(&tx, project, &edge.from, false)?;
        ensure_concept(&tx, project, &edge.to, false)?;
        tx.execute("INSERT INTO concept_edges VALUES(?1,?2,?3,?4,?5,?6)
            ON CONFLICT(project,parent,child,relation) DO UPDATE SET reason=excluded.reason,suggested=excluded.suggested WHERE concept_edges.suggested OR NOT excluded.suggested",params![project,edge.from,edge.to,edge.relation.key(),edge.reason,edge.suggested])?;
        tx.commit()?;
        Ok(())
    }
    pub fn knowledge_disconnect(&self, project: &str, edge: &ConceptEdge) -> Result<()> {
        self.ensure_active_project(project)?;
        self.conn.execute(
            "DELETE FROM concept_edges WHERE project=?1 AND parent=?2 AND child=?3 AND relation=?4",
            params![project, edge.from, edge.to, edge.relation.key()],
        )?;
        Ok(())
    }
}
