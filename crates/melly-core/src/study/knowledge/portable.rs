//! Export the raw history. Recompute learning states from restored evidence rather than trusting a cached grade.
use super::*;
use crate::study::{SourceKind, portable::BackupNote};
use std::collections::{HashMap, HashSet};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Node {
    name: String,
    encountered: bool,
    sources: Vec<StudySource>,
    notes: Vec<String>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Amendment {
    at: i64,
    change: AssessmentUpdate,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Attempt {
    at: i64,
    input: Assessment,
    changes: Vec<Amendment>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ProjectGraph {
    project: String,
    nodes: Vec<Node>,
    edges: Vec<ConceptEdge>,
    attempts: Vec<Attempt>,
    goal: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    lessons: Vec<crate::study::lesson::portable::BackupLesson>,
}
const MAX_RECORDS: usize = 50_000;
const LAST_DATE: i64 = 4_102_444_800_000;
pub(crate) fn validate(
    graphs: &[ProjectGraph],
    projects: &HashSet<String>,
    files: &HashMap<&str, &str>,
    notes: &[BackupNote],
) -> Result<usize> {
    let owners: HashMap<_, _> = notes.iter().map(|n| (&n.id, &n.project_id)).collect();
    let practice: HashMap<_, _> = notes
        .iter()
        .flat_map(|n| n.attempt_ids().map(move |id| (id, n.project_id.as_str())))
        .collect();
    let mut total = 0;
    let mut count = 0;
    let mut ids = HashSet::new();
    let mut graph_ids = HashSet::new();
    let mut lesson_ids = HashSet::new();
    for g in graphs {
        ensure!(
            projects.contains(&g.project) && graph_ids.insert(&g.project),
            "Invalid knowledge map owner"
        );
        let names: HashSet<_> = g
            .nodes
            .iter()
            .map(|n| n.name.to_ascii_lowercase())
            .collect();
        ensure!(names.len() == g.nodes.len(), "Duplicate concept in backup");
        let has = |s: &str| names.contains(&s.to_ascii_lowercase());
        let source = |s: &StudySource| -> Result<()> {
            super::super::notes::validate_snapshot(s)?;
            if s.kind == SourceKind::File {
                valid_id(&s.id)?;
                ensure!(
                    files.get(s.id.as_str()).is_none_or(|p| *p == g.project),
                    "Concept source belongs to another project"
                );
            }
            Ok(())
        };
        let assessments = g
            .attempts
            .iter()
            .map(|a| (a.input.id.as_str(), &a.input))
            .collect();
        count += crate::study::lesson::portable::validate(
            &g.lessons,
            &names,
            &assessments,
            source,
            &mut lesson_ids,
        )?;
        ensure!(g.goal.as_deref().is_none_or(has), "Unknown learning goal");
        for n in &g.nodes {
            name_field(&n.name)?;
            for s in &n.sources {
                source(s)?;
            }
            ensure!(
                n.notes.iter().all(|id| owners.get(id) == Some(&&g.project)),
                "Unknown concept note"
            );
            count += 1 + n.sources.len() + n.notes.len();
        }
        for e in &g.edges {
            e.validate()?;
            ensure!(has(&e.from) && has(&e.to), "Unknown concept connection");
            count += 1;
        }
        validate_prerequisites(&g.edges)?;
        for a in &g.attempts {
            a.input.validate()?;
            ensure!(
                practice
                    .get(a.input.id.as_str())
                    .is_none_or(|owner| *owner == g.project),
                "Learning attempt belongs to another project"
            );
            if let Some(s) = &a.input.source {
                source(s)?;
            }
            ensure!(
                has(&a.input.concept) && ids.insert(&a.input.id) && (0..=LAST_DATE).contains(&a.at),
                "Invalid learning attempt"
            );
            for c in &a.changes {
                c.change.validate()?;
                ensure!(
                    (0..=LAST_DATE).contains(&c.at),
                    "Invalid learning amendment"
                );
            }
            count += 1 + a.changes.len();
        }
        ensure!(
            count <= MAX_RECORDS,
            "Backup contains too many learning records"
        );
        total += serde_json::to_vec(g)?.len();
    }
    Ok(total)
}
// Restores obey the same acyclic confirmed-prerequisite rule as interactive edits.
// Walk once, so a deep curriculum does not recurse or perform a search per edge.
fn validate_prerequisites(edges: &[ConceptEdge]) -> Result<()> {
    let mut dependents = HashMap::<String, Vec<String>>::new();
    let mut pending = HashMap::<String, usize>::new();
    for edge in edges
        .iter()
        .filter(|e| !e.suggested && e.relation == Relation::Prerequisite)
    {
        let from = edge.from.to_ascii_lowercase();
        let to = edge.to.to_ascii_lowercase();
        pending.entry(from.clone()).or_default();
        *pending.entry(to.clone()).or_default() += 1;
        dependents.entry(from).or_default().push(to);
    }
    let mut ready: Vec<_> = pending
        .iter()
        .filter(|(_, count)| **count == 0)
        .map(|(name, _)| name.clone())
        .collect();
    let mut visited = 0;
    while let Some(name) = ready.pop() {
        visited += 1;
        for next in dependents.remove(&name).unwrap_or_default() {
            if let Some(count) = pending.get_mut(&next) {
                *count -= 1;
                if *count == 0 {
                    ready.push(next);
                }
            }
        }
    }
    ensure!(
        visited == pending.len(),
        "Knowledge backup contains a prerequisite cycle"
    );
    Ok(())
}
fn collect<T: Serialize>(
    rows: impl Iterator<Item = rusqlite::Result<T>>,
    left: &mut usize,
    count: &mut usize,
) -> Result<Vec<T>> {
    let mut out = Vec::new();
    for r in rows {
        let r = r?;
        *left = left
            .checked_sub(serde_json::to_vec(&r)?.len())
            .context("Learning history exceeds backup limit")?;
        *count += 1;
        ensure!(*count <= MAX_RECORDS, "Export a smaller learning project");
        out.push(r);
    }
    Ok(out)
}
impl Store {
    pub(crate) fn backup_knowledge(
        &self,
        project: Option<&str>,
        mut left: usize,
    ) -> Result<Vec<ProjectGraph>> {
        let projects = self
            .conn
            .prepare("SELECT DISTINCT project FROM concepts WHERE ?1 IS NULL OR project=?1")?
            .query_map([project], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut graphs = Vec::new();
        let mut count = 0;
        for p in projects {
            let goal = self
                .conn
                .query_row(
                    "SELECT name FROM knowledge_goals WHERE project=?1",
                    [&p],
                    |r| r.get(0),
                )
                .optional()?;
            let mut nodes = collect(
                self.conn
                    .prepare("SELECT name,encountered FROM concepts WHERE project=?1")?
                    .query_map([&p], |r| {
                        Ok(Node {
                            name: r.get(0)?,
                            encountered: r.get(1)?,
                            sources: vec![],
                            notes: vec![],
                        })
                    })?,
                &mut left,
                &mut count,
            )?;
            let mut sources = self.conn.prepare(
                "SELECT source FROM concept_sources WHERE project=?1 AND name=?2 ORDER BY rowid",
            )?;
            let mut notes = self.conn.prepare(
                "SELECT note FROM concept_notes WHERE project=?1 AND name=?2 ORDER BY rowid",
            )?;
            for n in &mut nodes {
                n.sources = collect(
                    sources.query_map([&p, &n.name], |r| map::json(r.get(0)?))?,
                    &mut left,
                    &mut count,
                )?;
                n.notes = collect(
                    notes.query_map([&p, &n.name], |r| r.get(0))?,
                    &mut left,
                    &mut count,
                )?;
            }
            let edges=collect(self.conn.prepare("SELECT parent,child,relation,reason,suggested FROM concept_edges WHERE project=?1")?.query_map([&p],map::edge)?,&mut left,&mut count)?;
            let mut attempts = collect(
                self.conn
                    .prepare(
                        "SELECT at,input FROM concept_attempts WHERE project=?1 ORDER BY at,rowid",
                    )?
                    .query_map([&p], |r| {
                        Ok(Attempt {
                            at: r.get(0)?,
                            input: map::json(r.get(1)?)?,
                            changes: vec![],
                        })
                    })?,
                &mut left,
                &mut count,
            )?;
            let mut changes = self.conn.prepare(
                "SELECT at,change FROM concept_amendments WHERE attempt=?1 ORDER BY rowid",
            )?;
            for a in &mut attempts {
                a.changes = collect(
                    changes.query_map([&a.input.id], |r| {
                        Ok(Amendment {
                            at: r.get(0)?,
                            change: map::json(r.get(1)?)?,
                        })
                    })?,
                    &mut left,
                    &mut count,
                )?;
            }
            let lessons =
                crate::study::lesson::portable::collect(&self.conn, &p, &mut left, &mut count)?;
            graphs.push(ProjectGraph {
                lessons,
                project: p,
                nodes,
                edges,
                attempts,
                goal,
            });
        }
        Ok(graphs)
    }
}
pub(crate) fn restore(
    db: &Connection,
    graphs: &[ProjectGraph],
    map: &HashMap<String, String>,
    files: &HashMap<&str, &str>,
    missing: &mut HashMap<(String, String), String>,
    attempts: &HashMap<String, String>,
) -> Result<()> {
    for g in graphs {
        let p = &map[&g.project];
        let mut remap = |s: &StudySource| {
            let mut s = s.clone();
            if s.kind == SourceKind::File {
                s.id = if files.get(s.id.as_str()) == Some(&g.project.as_str()) {
                    map[&s.id].clone()
                } else {
                    missing
                        .entry((g.project.clone(), s.id))
                        .or_insert_with(|| uuid::Uuid::new_v4().to_string())
                        .clone()
                };
            }
            s
        };
        for n in &g.nodes {
            ensure_concept(db, p, &n.name, n.encountered)?;
            for s in &n.sources {
                attach(db, p, &n.name, &remap(s))?;
            }
            for id in &n.notes {
                db.execute(
                    "INSERT INTO concept_notes VALUES(?1,?2,?3)",
                    params![p, n.name, map[id]],
                )?;
            }
        }
        for e in &g.edges {
            db.execute(
                "INSERT INTO concept_edges VALUES(?1,?2,?3,?4,?5,?6)",
                params![p, e.from, e.to, e.relation.key(), e.reason, e.suggested],
            )?;
        }
        let mut assessed = HashSet::new();
        let mut lesson_attempts = HashMap::new();
        for a in &g.attempts {
            let mut input = a.input.clone();
            input.id = attempts
                .get(&input.id)
                .cloned()
                .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
            lesson_attempts.insert(a.input.id.clone(), input.id.clone());
            input.source = input.source.as_ref().map(&mut remap);
            db.execute(
                "INSERT INTO concept_attempts VALUES(?1,?2,?3,?4,?5)",
                params![
                    input.id,
                    p,
                    input.concept,
                    a.at,
                    serde_json::to_string(&input)?
                ],
            )?;
            for c in &a.changes {
                db.execute(
                    "INSERT INTO concept_amendments VALUES(?1,?2,?3)",
                    params![input.id, c.at, serde_json::to_string(&c.change)?],
                )?;
            }
            assessed.insert(input.concept);
        }
        crate::study::lesson::portable::restore(db, p, &g.lessons, &lesson_attempts, &mut remap)?;
        for name in assessed {
            super::map::recompute(db, p, &name)?;
        }
        if let Some(name) = &g.goal {
            db.execute("INSERT INTO knowledge_goals VALUES(?1,?2)", [p, name])?;
        }
    }
    Ok(())
}
