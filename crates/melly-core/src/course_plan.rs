//! A local curriculum with stable lesson keys and transactionally saved revisions.
use crate::{
    course_materials::{Material, OutlineItem},
    models::Source,
    storage::Store,
    study::{SourceKind, StudySource},
};
use anyhow::{Context, Result, ensure};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

mod extract;
mod portable;

const MAX_NODES: usize = 128;
const MAX_HISTORY: usize = 8;
const GENERATOR: u32 = 2;
pub(crate) const SCHEMA: &str = "
    CREATE TABLE IF NOT EXISTS course_study_plans(
        project TEXT PRIMARY KEY REFERENCES folders(id) ON DELETE CASCADE,
        workspace TEXT NOT NULL
    );";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanOrigin {
    Material,
    Learner,
    Course,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlanNode {
    pub id: String,
    pub label: String,
    /// The saved lesson and assessment key, independent of future label edits.
    pub concept: String,
    pub parent_id: Option<String>,
    pub prerequisite_ids: Vec<String>,
    pub sources: Vec<StudySource>,
    pub origin: PlanOrigin,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoursePlan {
    pub revision: String,
    pub nodes: Vec<PlanNode>,
    pub can_undo: bool,
    pub change_summary: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum PlanEdit {
    Rename {
        id: String,
        label: String,
    },
    Move {
        id: String,
        parent_id: Option<String>,
        before_id: Option<String>,
    },
    SetPrerequisites {
        id: String,
        prerequisite_ids: Vec<String>,
    },
    Add {
        id: String,
        label: String,
        parent_id: Option<String>,
        before_id: Option<String>,
        #[serde(default)]
        prerequisite_ids: Vec<String>,
        #[serde(default)]
        sources: Vec<StudySource>,
    },
    Remove {
        id: String,
    },
}

#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
struct Snapshot {
    nodes: Vec<PlanNode>,
    hidden: HashSet<String>,
}

#[derive(Serialize, Deserialize)]
pub(crate) struct Workspace {
    fingerprint: String,
    revision: String,
    baseline: Vec<PlanNode>,
    current: Snapshot,
    history: Vec<Snapshot>,
    change_summary: Option<String>,
}
impl Workspace {
    fn plan(&self) -> CoursePlan {
        CoursePlan {
            revision: self.revision.clone(),
            nodes: self.current.nodes.clone(),
            can_undo: !self.history.is_empty(),
            change_summary: self.change_summary.clone(),
        }
    }

    fn replace(&mut self, next: Snapshot, summary: String) {
        let previous = std::mem::replace(&mut self.current, next);
        self.history.push(previous);
        if self.history.len() > MAX_HISTORY {
            self.history.remove(0);
        }
        self.revision = Uuid::new_v4().to_string();
        self.change_summary = Some(summary);
    }

    fn check_revision(&self, expected: &str) -> Result<()> {
        ensure!(
            self.revision == expected,
            "The study plan changed. Open the current plan and try again."
        );
        Ok(())
    }
}

fn id_for(project: &str, key: &str) -> String {
    let hash = crate::linked::revision(format!("{project}\0{key}").as_bytes());
    format!(
        "{}-{}-8{}-8{}-{}",
        &hash[..8],
        &hash[8..12],
        &hash[13..16],
        &hash[17..20],
        &hash[20..32]
    )
}

fn normalized(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Shell directives and extraction artifacts are not curriculum labels. Legacy keys remain intact.
pub(crate) fn is_artifact(text: &str) -> bool {
    let lower = text.trim().to_ascii_lowercase();
    lower.starts_with("#!")
        || lower.starts_with("!/")
        || lower.starts_with("/bin/")
        || lower.starts_with("/usr/bin/")
        || lower.starts_with("/usr/local/bin/")
        || lower.starts_with("! /")
        || lower.starts_with("```")
}

pub(crate) fn historical_label(concept: &str) -> String {
    if is_artifact(concept) {
        "Earlier lesson".into()
    } else {
        concept.into()
    }
}

fn valid_label(label: &str) -> bool {
    label == label.trim()
        && (1..=140).contains(&label.len())
        && label.chars().any(char::is_alphanumeric)
        && !label.chars().any(char::is_control)
        && !is_artifact(label)
}

fn unique_concept(label: &str, used: &mut HashSet<String>) -> String {
    if used.insert(label.to_lowercase()) {
        return label.into();
    }
    for n in 2.. {
        let candidate = format!("{label} ({n})");
        if used.insert(candidate.to_lowercase()) {
            return candidate;
        }
    }
    unreachable!()
}

fn safe_sources(nodes: &mut [PlanNode], available: &HashSet<&str>) {
    for node in nodes {
        node.sources.retain(|s| available.contains(s.id.as_str()));
    }
}

fn clean_links(nodes: &mut [PlanNode]) {
    let ids: HashSet<_> = nodes.iter().map(|n| n.id.clone()).collect();
    for node in nodes {
        node.parent_id = node.parent_id.take().filter(|parent| ids.contains(parent));
        node.prerequisite_ids.retain(|id| ids.contains(id));
    }
}

fn validate_nodes(nodes: &[PlanNode]) -> Result<()> {
    ensure!(
        nodes.len() <= MAX_NODES,
        "Use up to {MAX_NODES} skills per study plan"
    );
    let mut ids = HashSet::new();
    let mut concepts = HashSet::new();
    for node in nodes {
        crate::projects::valid_id(&node.id)?;
        ensure!(ids.insert(node.id.as_str()), "Two skills have the same ID");
        ensure!(
            valid_label(&node.label)
                && valid_label(&node.concept)
                && concepts.insert(node.concept.to_lowercase()),
            "Use a distinct, readable skill name of up to 140 bytes"
        );
        ensure!(
            node.prerequisite_ids.len() <= 12 && node.sources.len() <= 4,
            "A skill has too many prerequisites or sources"
        );
        for source in &node.sources {
            ensure!(
                source.kind == SourceKind::File
                    && !source.quote.trim().is_empty()
                    && source.quote.len() <= 1200
                    && source.title.len() <= 1024
                    && source.locator.len() <= 48,
                "Choose a valid course passage"
            );
            crate::projects::valid_id(&source.id)?;
        }
    }
    for node in nodes {
        ensure!(
            node.parent_id.as_deref().is_none_or(|id| ids.contains(id))
                && node
                    .prerequisite_ids
                    .iter()
                    .all(|id| ids.contains(id.as_str()))
                && node.prerequisite_ids.iter().collect::<HashSet<_>>().len()
                    == node.prerequisite_ids.len(),
            "Choose prerequisites and parent skills from this plan"
        );
    }
    ensure!(
        graph_is_acyclic(nodes, |n| n.parent_id.as_deref().into_iter().collect()),
        "A skill cannot be inside itself or one of its children"
    );
    ensure!(
        graph_is_acyclic(nodes, |n| n
            .prerequisite_ids
            .iter()
            .map(String::as_str)
            .collect()),
        "Prerequisites cannot form a loop"
    );
    Ok(())
}

fn graph_is_acyclic<'a>(
    nodes: &'a [PlanNode],
    edges: impl Fn(&'a PlanNode) -> Vec<&'a str>,
) -> bool {
    let mut visited = HashSet::new();
    let graph: HashMap<_, _> = nodes.iter().map(|n| (n.id.as_str(), edges(n))).collect();
    for _ in 0..nodes.len() {
        let before = visited.len();
        for (id, depends) in &graph {
            if depends.iter().all(|n| visited.contains(n)) {
                visited.insert(*id);
            }
        }
        if visited.len() == before {
            break;
        }
    }
    visited.len() == nodes.len()
}

fn move_before(
    nodes: &mut Vec<PlanNode>,
    mut node: PlanNode,
    parent: &Option<String>,
    before: &Option<String>,
) -> Result<()> {
    let target = if let Some(before) = before {
        nodes
            .iter()
            .position(|other| other.id == *before && other.parent_id == *parent)
            .context("Choose a neighboring skill in the same group")?
    } else {
        nodes
            .iter()
            .rposition(|other| other.parent_id == *parent)
            .map_or(nodes.len(), |n| n + 1)
    };
    node.parent_id.clone_from(parent);
    nodes.insert(target, node);
    Ok(())
}

fn apply_edits(
    current: &Snapshot,
    baseline: &[PlanNode],
    edits: &[PlanEdit],
    mut verify: impl FnMut(&StudySource) -> Result<StudySource>,
) -> Result<Snapshot> {
    ensure!(
        (1..=32).contains(&edits.len()),
        "Apply between 1 and 32 plan changes"
    );
    let mut next = current.clone();
    for edit in edits {
        let id = match edit {
            PlanEdit::Rename { id, .. }
            | PlanEdit::Move { id, .. }
            | PlanEdit::SetPrerequisites { id, .. }
            | PlanEdit::Add { id, .. }
            | PlanEdit::Remove { id } => id,
        };
        let found = next.nodes.iter().position(|node| node.id == *id);
        if let PlanEdit::Add {
            label,
            parent_id,
            before_id,
            prerequisite_ids,
            sources,
            ..
        } = edit
        {
            ensure!(
                found.is_none()
                    && !next.hidden.contains(id)
                    && !baseline.iter().any(|n| n.id == *id),
                "Two skills have the same ID"
            );
            ensure!(
                valid_label(label) && sources.len() <= 4,
                "Use a readable skill name and up to four sources"
            );
            let mut keys: HashSet<_> = next
                .nodes
                .iter()
                .chain(baseline)
                .map(|node| node.concept.to_lowercase())
                .collect();
            let node = PlanNode {
                id: id.clone(),
                label: label.clone(),
                concept: unique_concept(label, &mut keys),
                parent_id: None,
                prerequisite_ids: prerequisite_ids.clone(),
                sources: sources.iter().map(&mut verify).collect::<Result<_>>()?,
                origin: PlanOrigin::Learner,
            };
            move_before(&mut next.nodes, node, parent_id, before_id)?;
            continue;
        }
        let at = found.context("The selected skill is no longer in the plan")?;
        match edit {
            PlanEdit::Rename { label, .. } => next.nodes[at].label.clone_from(label),
            PlanEdit::Move {
                parent_id,
                before_id,
                ..
            } => {
                let node = next.nodes.remove(at);
                move_before(&mut next.nodes, node, parent_id, before_id)?;
            }
            PlanEdit::SetPrerequisites {
                prerequisite_ids, ..
            } => {
                next.nodes[at].prerequisite_ids.clone_from(prerequisite_ids);
            }
            PlanEdit::Remove { .. } => {
                let removed = next.nodes.remove(at);
                if baseline.iter().any(|n| n.id == *id) {
                    next.hidden.insert(id.clone());
                }
                for node in &mut next.nodes {
                    if node.parent_id.as_ref() == Some(id) {
                        node.parent_id.clone_from(&removed.parent_id);
                    }
                    node.prerequisite_ids.retain(|n| n != id);
                }
            }
            PlanEdit::Add { .. } => unreachable!(),
        }
    }
    validate_nodes(&next.nodes)?;
    ensure!(
        next.hidden.len() <= 4 * MAX_NODES,
        "This plan contains too many removed skills"
    );
    Ok(next)
}

impl Store {
    pub(crate) fn plan_workspace(&self, project: &str) -> Result<Option<Workspace>> {
        self.conn
            .query_row(
                "SELECT workspace FROM course_study_plans WHERE project=?1",
                [project],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .map(|json| serde_json::from_str(&json).context("Could not read the saved study plan"))
            .transpose()
    }

    fn write_plan(
        &self,
        project: &str,
        workspace: &Workspace,
        expected: Option<&str>,
    ) -> Result<()> {
        let json = serde_json::to_string(workspace)?;
        let changed = if let Some(expected) = expected {
            self.conn.execute(
                "UPDATE course_study_plans SET workspace=?2
                 WHERE project=?1 AND json_extract(workspace,'$.revision')=?3",
                params![project, json, expected],
            )?
        } else {
            self.conn.execute(
                "INSERT INTO course_study_plans(project,workspace) VALUES(?1,?2) ON CONFLICT(project) DO NOTHING",
                params![project, json],
            )?
        };
        ensure!(
            changed == 1,
            "The study plan changed. Open the current plan and try again."
        );
        Ok(())
    }

    pub fn course_study_plan(&self, project: &str) -> Result<CoursePlan> {
        Ok(self.current_plan_workspace(project)?.plan())
    }

    fn current_plan_workspace(&self, project: &str) -> Result<Workspace> {
        let course = self.course(project)?;
        let mut materials = self.course_materials(project)?;
        let legacy = self.saved_course_outline(project)?.unwrap_or_default();
        let files = materials
            .iter()
            .map(|m| {
                let file = &m.file;
                let stamp = m
                    .details
                    .allowed()
                    .then(|| {
                        self.managed_file_path(&file.id)
                            .ok()
                            .and_then(|path| std::fs::metadata(path).ok())
                            .and_then(|meta| meta.modified().ok())
                            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                    })
                    .flatten();
                (
                    &file.id,
                    &file.revision,
                    &file.name,
                    m.details.role,
                    m.details.answer_content,
                    m.indexed_passages,
                    stamp,
                )
            })
            .collect::<Vec<_>>();
        let fingerprint = crate::linked::revision(&serde_json::to_vec(&(
            GENERATOR,
            &course.title,
            &files,
            &legacy,
        ))?);
        let saved = self.plan_workspace(project)?;
        if let Some(previous) = &saved
            && previous.fingerprint == fingerprint
        {
            return Ok(saved.expect("matched workspace"));
        }
        materials.retain(|m| m.details.allowed() && m.indexed_passages > 0);
        let available: Vec<_> = materials
            .iter()
            .take(64)
            .filter(|m| self.verify_project_file(&m.file).is_ok())
            .collect();
        let allowed: HashSet<_> = available.iter().map(|m| m.file.id.as_str()).collect();
        let mut baseline = extract::generate(self, &course, &available, &legacy)?;
        let old_revision = saved.as_ref().map(|previous| previous.revision.clone());
        let workspace = if let Some(mut previous) = saved {
            preserve_concept_keys(&mut baseline, &previous);
            let next = refresh(&previous, &baseline, &allowed);
            let added = baseline
                .iter()
                .filter(|node| !previous.baseline.iter().any(|old| old.id == node.id))
                .count();
            let before = previous.baseline.len();
            let removed = before.saturating_add(added).saturating_sub(baseline.len());
            let summary = match (added, removed) {
                (0, 0) => "Updated study-plan sources.".into(),
                (n, 0) => format!("Added {n} {} from the current materials.", skill_word(n)),
                (0, n) => format!("Removed {n} {} from the material outline.", skill_word(n)),
                (added, removed) => format!(
                    "Updated the material outline with {added} added and {removed} removed."
                ),
            };
            previous.fingerprint = fingerprint;
            previous.baseline = baseline;
            if previous.current != next {
                previous.replace(next, summary);
            } else {
                previous.revision = Uuid::new_v4().to_string();
            }
            previous
        } else {
            let summary = if baseline.iter().any(|n| n.origin == PlanOrigin::Material) {
                Some(format!(
                    "Built {} {} from the course materials.",
                    baseline.len(),
                    skill_word(baseline.len())
                ))
            } else {
                None
            };
            Workspace {
                fingerprint,
                revision: Uuid::new_v4().to_string(),
                current: Snapshot {
                    nodes: baseline.clone(),
                    hidden: HashSet::new(),
                },
                baseline,
                history: Vec::new(),
                change_summary: summary,
            }
        };
        validate_nodes(&workspace.current.nodes)?;
        self.write_plan(project, &workspace, old_revision.as_deref())?;
        Ok(workspace)
    }

    pub fn course_validate_plan_edits(
        &self,
        project: &str,
        expected_revision: &str,
        edits: &[PlanEdit],
    ) -> Result<CoursePlan> {
        let workspace = self.current_plan_workspace(project)?;
        workspace.check_revision(expected_revision)?;
        let mut plan = workspace.plan();
        plan.nodes = self.edited_plan(project, &workspace, edits)?.nodes;
        Ok(plan)
    }

    pub fn course_apply_plan(
        &self,
        project: &str,
        expected_revision: &str,
        edits: &[PlanEdit],
    ) -> Result<CoursePlan> {
        let mut workspace = self.current_plan_workspace(project)?;
        workspace.check_revision(expected_revision)?;
        let next = self.edited_plan(project, &workspace, edits)?;
        if workspace.current != next {
            workspace.replace(next, "Study plan updated.".into());
            self.write_plan(project, &workspace, Some(expected_revision))?;
        }
        Ok(workspace.plan())
    }

    fn edited_plan(
        &self,
        project: &str,
        workspace: &Workspace,
        edits: &[PlanEdit],
    ) -> Result<Snapshot> {
        let materials = self.course_materials(project)?;
        let allowed: HashSet<_> = materials
            .iter()
            .filter(|m| m.details.allowed())
            .map(|m| m.file.id.clone())
            .collect();
        let mut checked = HashSet::new();
        apply_edits(&workspace.current, &workspace.baseline, edits, |source| {
            ensure!(
                source.kind == SourceKind::File && allowed.contains(&source.id),
                "This source is unavailable in the course"
            );
            if checked.insert(source.id.clone()) {
                self.verify_project_file(&self.project_file(&source.id)?)?;
            }
            let (reference, _) = self
                .plan_citation(source, &allowed)?
                .context("The cited passage could not be verified")?;
            Ok(reference)
        })
    }

    pub fn course_undo_plan(&self, project: &str, expected_revision: &str) -> Result<CoursePlan> {
        let mut workspace = self.current_plan_workspace(project)?;
        workspace.check_revision(expected_revision)?;
        let mut previous = workspace
            .history
            .pop()
            .context("There is no study-plan change to undo")?;
        let materials = self.course_materials(project)?;
        let allowed: HashSet<String> = materials
            .iter()
            .filter(|m| m.details.allowed() && self.verify_project_file(&m.file).is_ok())
            .map(|m| m.file.id.clone())
            .collect();
        for node in &mut previous.nodes {
            let mut sources = Vec::new();
            for source in &node.sources {
                if let Some((citation, _)) = self.plan_citation(source, &allowed)? {
                    sources.push(citation);
                }
            }
            node.sources = sources;
        }
        previous
            .nodes
            .retain(|n| n.origin != PlanOrigin::Material || !n.sources.is_empty());
        clean_links(&mut previous.nodes);
        workspace.current = previous;
        workspace.revision = Uuid::new_v4().to_string();
        workspace.change_summary = Some("Undid the last study-plan change.".into());
        self.write_plan(project, &workspace, Some(expected_revision))?;
        Ok(workspace.plan())
    }

    // Resolve the exact quote at its original page, line or timestamp. Only the native
    // passage title is retained, so proposed edits cannot fabricate citation metadata.
    fn plan_citation(
        &self,
        source: &StudySource,
        allowed: &HashSet<String>,
    ) -> Result<Option<(StudySource, String)>> {
        if source.kind != SourceKind::File
            || !allowed.contains(&source.id)
            || source.quote.trim().is_empty()
            || source.quote.len() > 1200
        {
            return Ok(None);
        }
        let mut sql = self.conn.prepare(
            "SELECT id,page,first_line,last_line,content FROM project_chunks WHERE file_id=?1 ORDER BY rowid LIMIT 2000",
        )?;
        let rows = sql.query_map([&source.id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<u32>>(1)?,
                r.get::<_, u32>(2)?,
                r.get::<_, u32>(3)?,
                r.get::<_, String>(4)?,
            ))
        })?;
        let quote = normalized(&source.quote);
        let file = self.project_file(&source.id)?;
        for row in rows {
            let (id, page, first, last, content) = row?;
            if let Some(line_range) = citation_range(&file.name, &source.locator, page, first, last)
                && normalized(&line_range.map_or(content.clone(), |(from, to)| {
                    content
                        .lines()
                        .skip((from - first) as usize)
                        .take((to - from + 1) as usize)
                        .collect::<Vec<_>>()
                        .join("\n")
                }))
                .contains(&quote)
            {
                return Ok(Some((
                    StudySource {
                        kind: SourceKind::File,
                        id: file.id,
                        locator: source.locator.clone(),
                        title: file.name,
                        quote: source.quote.clone(),
                    },
                    format!("file:{id}"),
                )));
            }
        }
        Ok(None)
    }

    pub(crate) fn course_plan_references(
        &self,
        project: &str,
        node: &PlanNode,
    ) -> Result<Vec<Source>> {
        let allowed = self
            .course_materials(project)?
            .into_iter()
            .filter(|m| m.details.allowed())
            .map(|m| m.file.id)
            .collect();
        let mut ids = Vec::new();
        for source in &node.sources {
            if let Some((_, id)) = self.plan_citation(source, &allowed)?
                && !ids.contains(&id)
            {
                ids.push(id);
            }
        }
        let refs = ids.iter().map(String::as_str).collect::<Vec<_>>();
        self.course_reference_batch(project, &refs)
    }
}

pub(crate) fn concept_label(
    db: &rusqlite::Connection,
    project: &str,
    concept: &str,
) -> Result<String> {
    Ok(db
        .query_row(
            "SELECT json_extract(node.value,'$.label')
         FROM course_study_plans p,json_each(p.workspace,'$.current.nodes') node
         WHERE p.project=?1 AND json_extract(node.value,'$.concept')=?2",
            params![project, concept],
            |row| row.get(0),
        )
        .optional()?
        .unwrap_or_else(|| historical_label(concept)))
}

fn skill_word(count: usize) -> &'static str {
    if count == 1 { "skill" } else { "skills" }
}

fn citation_range(
    name: &str,
    locator: &str,
    page: Option<u32>,
    first: u32,
    last: u32,
) -> Option<Option<(u32, u32)>> {
    if let Some(page) = page {
        return (locator == format!("page:{page}")).then_some(None);
    }
    if extract::timed(name) {
        return (locator
            == format!(
                "time:{}-{}",
                first.saturating_sub(1),
                last.saturating_sub(1)
            ))
        .then_some(None);
    }
    let (from, to) = locator.strip_prefix("lines:")?.split_once('-')?;
    let (from, to) = (from.parse::<u32>().ok()?, to.parse::<u32>().ok()?);
    (first <= from && from <= to && to <= last).then_some(Some((from, to)))
}

fn preserve_concept_keys(baseline: &mut [PlanNode], saved: &Workspace) {
    let existing: HashMap<_, _> = saved
        .baseline
        .iter()
        .chain(&saved.current.nodes)
        .map(|n| (n.id.as_str(), n.concept.as_str()))
        .collect();
    let mut keys: HashSet<_> = existing.values().map(|s| s.to_lowercase()).collect();
    for node in baseline {
        node.concept = existing.get(node.id.as_str()).map_or_else(
            || unique_concept(&node.label, &mut keys),
            |name| (*name).into(),
        );
    }
}

fn refresh(previous: &Workspace, baseline: &[PlanNode], allowed: &HashSet<&str>) -> Snapshot {
    let mut next = previous.current.clone();
    let old: HashMap<_, _> = previous
        .baseline
        .iter()
        .map(|n| (n.id.as_str(), n))
        .collect();
    let fresh: HashMap<_, _> = baseline.iter().map(|n| (n.id.as_str(), n)).collect();
    next.nodes.retain_mut(|node| {
        let Some(old) = old.get(node.id.as_str()) else {
            return true;
        };
        let Some(updated) = fresh.get(node.id.as_str()) else {
            return false;
        };
        if node.label == old.label {
            node.label.clone_from(&updated.label);
        }
        if node.parent_id == old.parent_id {
            node.parent_id.clone_from(&updated.parent_id);
        }
        if node.prerequisite_ids == old.prerequisite_ids {
            node.prerequisite_ids.clone_from(&updated.prerequisite_ids);
        }
        node.sources.clone_from(&updated.sources);
        true
    });
    let mut active: HashSet<_> = next.nodes.iter().map(|n| n.id.clone()).collect();
    for node in baseline {
        if next.nodes.len() >= MAX_NODES {
            break;
        }
        if next.hidden.contains(&node.id) || !active.insert(node.id.clone()) {
            continue;
        }
        // A source-driven refresh preserves manual ordering and places new topics by
        // their nearest source-ordered follower or the end of the same group.
        let before = baseline
            .iter()
            .skip_while(|n| n.id != node.id)
            .skip(1)
            .find(|n| {
                n.parent_id == node.parent_id
                    && next
                        .nodes
                        .iter()
                        .any(|current| current.id == n.id && current.parent_id == node.parent_id)
            })
            .map(|n| n.id.clone());
        move_before(&mut next.nodes, node.clone(), &node.parent_id, &before)
            .expect("checked sibling");
    }
    safe_sources(&mut next.nodes, allowed);
    clean_links(&mut next.nodes);
    if !graph_is_acyclic(&next.nodes, |n| {
        n.parent_id.as_deref().into_iter().collect()
    }) {
        for node in &mut next.nodes {
            node.parent_id = fresh
                .get(node.id.as_str())
                .and_then(|n| n.parent_id.clone());
        }
    }
    if !graph_is_acyclic(&next.nodes, |n| {
        n.prerequisite_ids.iter().map(String::as_str).collect()
    }) {
        for node in &mut next.nodes {
            node.prerequisite_ids = fresh
                .get(node.id.as_str())
                .map_or_else(Vec::new, |n| n.prerequisite_ids.clone());
        }
    }
    clean_links(&mut next.nodes);
    next
}
