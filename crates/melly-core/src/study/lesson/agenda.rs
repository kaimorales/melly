use super::*;
use crate::course_plan::PlanNode;
use std::collections::{HashMap, HashSet};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExamAgenda {
    pub exam_date: Option<String>,
    pub days_until_exam: Option<i64>,
    pub daily_minutes: u16,
    pub scheduled_minutes: u16,
    pub due_count: usize,
    pub uncovered_count: usize,
    pub items: Vec<AgendaItem>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgendaItem {
    pub concept: String,
    pub skill_id: Option<String>,
    pub session_id: Option<String>,
    pub kind: AgendaKind,
    pub minutes: u16,
    pub due_at: Option<i64>,
    pub demonstrated: bool,
    pub mastered: bool,
    pub reason: &'static str,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AgendaKind {
    Review,
    Rehearse,
    Resume,
    Learn,
}

impl AgendaKind {
    fn minutes(self) -> u16 {
        match self {
            Self::Review => 6,
            Self::Rehearse => 8,
            Self::Resume => 10,
            Self::Learn => 15,
        }
    }
}

fn words(text: &str) -> String {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(str::to_lowercase)
        .collect::<Vec<_>>()
        .join(" ")
}

fn on_syllabus(node: &PlanNode, assessment: &[String]) -> bool {
    let name = words(&node.label);
    let subject = name
        .split_once(' ')
        .and_then(|(verb, subject)| {
            matches!(
                verb,
                "apply"
                    | "calculate"
                    | "compare"
                    | "compute"
                    | "define"
                    | "describe"
                    | "explain"
                    | "identify"
                    | "interpret"
                    | "solve"
            )
            .then_some(subject)
        })
        .unwrap_or(&name);
    let phrase = format!(" {subject} ");
    !subject.is_empty() && assessment.iter().any(|quote| quote.contains(&phrase))
}

fn date_day(db: &Connection, iso: &str) -> Result<i64> {
    ensure!(iso.len() == 10, "Use a calendar date in YYYY-MM-DD form");
    db.query_row(
        "SELECT CASE WHEN date(?1,'+0 days')=?1 THEN unixepoch(?1)/86400 END",
        [iso],
        |row| row.get::<_, Option<i64>>(0),
    )?
    .context("Invalid calendar date")
}

struct Candidate<'a> {
    path: &'a PathConcept,
    node: Option<&'a PlanNode>,
    kind: AgendaKind,
    required: bool,
    explicit: bool,
    selected_at: i64,
}

impl Candidate<'_> {
    fn rank(&self, squeezed: bool) -> (u8, bool, bool, i64) {
        let category = match self.kind {
            AgendaKind::Review if !self.path.mastered => 0,
            AgendaKind::Resume => 1,
            AgendaKind::Learn if squeezed && !self.path.demonstrated => 2,
            AgendaKind::Rehearse if squeezed && !self.path.mastered => 2,
            AgendaKind::Review => 3,
            AgendaKind::Learn | AgendaKind::Rehearse => 4,
        };
        let timing = match self.kind {
            AgendaKind::Review => self.path.due_at.unwrap_or(i64::MAX),
            AgendaKind::Resume => -self.selected_at,
            _ => 0,
        };
        (category, !self.explicit, !self.required, timing)
    }

    fn item(self, minutes: u16) -> AgendaItem {
        let reason = match self.kind {
            AgendaKind::Review => "Time for a quick review so this stays fresh.",
            AgendaKind::Resume => "Pick up right where you left off.",
            AgendaKind::Learn if self.explicit => "Covered on your syllabus for the exam.",
            AgendaKind::Learn if self.required => "Good to learn first before later topics.",
            AgendaKind::Learn => "Up next in your study plan.",
            AgendaKind::Rehearse if self.path.mastered => {
                "Quick fresh practice before your exam. Your regular review date stays the same."
            }
            AgendaKind::Rehearse => {
                "Fresh practice on a topic you’re still building before the exam."
            }
        };
        AgendaItem {
            concept: self.path.name.clone(),
            skill_id: self.node.map(|node| node.id.clone()),
            session_id: self.path.session_id.clone(),
            kind: self.kind,
            minutes,
            due_at: self.path.due_at,
            demonstrated: self.path.demonstrated,
            mastered: self.path.mastered,
            reason,
        }
    }
}

fn node_ready<'a>(
    id: &'a str,
    ready: &HashSet<&str>,
    children: &HashMap<&'a str, Vec<&'a str>>,
    memo: &mut HashMap<&'a str, bool>,
    visiting: &mut HashSet<&'a str>,
) -> bool {
    if let Some(&done) = memo.get(id) {
        return done;
    }
    if ready.contains(id) {
        memo.insert(id, true);
        return true;
    }
    if !visiting.insert(id) {
        return false;
    }
    let done = children
        .get(id)
        .filter(|items| !items.is_empty())
        .is_some_and(|items| {
            items
                .iter()
                .all(|child| node_ready(child, ready, children, memo, visiting))
        });
    visiting.remove(id);
    memo.insert(id, done);
    done
}

fn prerequisites_ready<'a>(
    node: &'a PlanNode,
    by_id: &HashMap<&'a str, &'a PlanNode>,
    ready: &HashSet<&str>,
    children: &HashMap<&'a str, Vec<&'a str>>,
    memo: &mut HashMap<&'a str, bool>,
) -> bool {
    let mut seen = HashSet::new();
    let mut current = Some(node);
    while let Some(step) = current {
        if !seen.insert(step.id.as_str()) {
            break;
        }
        for prerequisite in &step.prerequisite_ids {
            let mut visiting = HashSet::new();
            if !node_ready(prerequisite.as_str(), ready, children, memo, &mut visiting) {
                return false;
            }
        }
        current = step
            .parent_id
            .as_deref()
            .and_then(|parent| by_id.get(parent).copied());
    }
    true
}

impl Store {
    pub fn course_exam_agenda(
        &self,
        project: &str,
        today: Option<&str>,
        timezone_offset: Option<i16>,
    ) -> Result<ExamAgenda> {
        let metadata = self.course(project)?;
        let now = current_time();
        let offset = i64::from(timezone_offset.unwrap_or(0));
        ensure!((-840..=840).contains(&offset), "Invalid time zone offset");
        let local_day = |at: i64| (at - offset * 60_000).div_euclid(schedule::DAY);
        let today = today
            .map(|date| date_day(&self.conn, date))
            .transpose()?
            .unwrap_or_else(|| local_day(now));
        let exam = metadata
            .exam_date
            .as_deref()
            .map(|date| date_day(&self.conn, date))
            .transpose()?;
        let days_until_exam = exam.map(|day| day - today);
        let daily_minutes = metadata.minutes.unwrap_or(25);
        let plan = self.course_study_plan(project)?;
        let progress = self.course_progress_at(project, now)?;
        let by_concept: HashMap<_, _> = progress
            .concepts
            .iter()
            .map(|p| (p.name.as_str(), p))
            .collect();
        let by_id: HashMap<_, _> = plan.nodes.iter().map(|n| (n.id.as_str(), n)).collect();
        let node_by_concept: HashMap<_, _> =
            plan.nodes.iter().map(|n| (n.concept.as_str(), n)).collect();
        let ready: HashSet<_> = plan
            .nodes
            .iter()
            .filter(|n| {
                by_concept
                    .get(n.concept.as_str())
                    .is_some_and(|p| p.demonstrated)
            })
            .map(|n| n.id.as_str())
            .collect();
        let retained: HashSet<_> = plan
            .nodes
            .iter()
            .filter(|n| {
                by_concept
                    .get(n.concept.as_str())
                    .is_some_and(|p| p.mastered)
            })
            .map(|n| n.id.as_str())
            .collect();
        let mut children: HashMap<&str, Vec<&str>> = HashMap::new();
        for node in &plan.nodes {
            if let Some(parent) = node.parent_id.as_deref()
                && by_id.contains_key(parent)
            {
                children.entry(parent).or_default().push(node.id.as_str());
            }
        }
        let groups: HashSet<_> = children.keys().copied().collect();
        let leaves: Vec<_> = plan
            .nodes
            .iter()
            .filter(|n| !groups.contains(n.id.as_str()))
            .collect();
        let uncovered_count = leaves
            .iter()
            .filter(|n| !retained.contains(n.id.as_str()))
            .count();
        let unlearned_count = leaves
            .iter()
            .filter(|n| !ready.contains(n.id.as_str()))
            .count();
        let mut ready_memo = HashMap::new();
        let unready_prereqs: HashSet<_> = plan
            .nodes
            .iter()
            .flat_map(|n| n.prerequisite_ids.iter().map(String::as_str))
            .filter(|id| {
                let mut visiting = HashSet::new();
                !node_ready(id, &ready, &children, &mut ready_memo, &mut visiting)
            })
            .collect();
        let assessment = if exam.is_some() {
            self.course_guidance(project)?
                .into_iter()
                .filter(|guide| guide.kind == "assessment")
                .map(|guide| format!(" {} ", words(&guide.source.quote)))
                .collect::<Vec<_>>()
        } else {
            Vec::new()
        };

        let mut statement = self.conn.prepare(
            "SELECT id,json_extract(state,'$.stage'),coalesce(json_extract(state,'$.lastSelectedAt'),0),json_extract(state,'$.lastExamPracticeAt') FROM course_lessons WHERE project=?1",
        )?;
        let sessions = statement
            .query_map([project], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    (
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, Option<i64>>(3)?,
                    ),
                ))
            })?
            .collect::<rusqlite::Result<HashMap<_, _>>>()?;
        let mut due_count = 0;
        let mut candidates = Vec::new();
        for path in &progress.concepts {
            if crate::course_plan::is_artifact(&path.name) {
                continue;
            }
            let node = node_by_concept.get(path.name.as_str()).copied();
            let required = node.is_some_and(|node| {
                let mut seen = HashSet::new();
                let mut step = Some(node);
                while let Some(current) = step {
                    if !seen.insert(current.id.as_str()) {
                        break;
                    }
                    if unready_prereqs.contains(current.id.as_str()) {
                        return true;
                    }
                    step = current
                        .parent_id
                        .as_deref()
                        .and_then(|parent| by_id.get(parent).copied());
                }
                false
            });
            let explicit = node.is_some_and(|node| on_syllabus(node, &assessment));
            // Broad grouping nodes organize child skills; schedule actionable leaf skills
            // instead of redundant container lessons.
            let actionable = node.is_some_and(|node| {
                !groups.contains(node.id.as_str())
                    && prerequisites_ready(node, &by_id, &ready, &children, &mut ready_memo)
            });
            let schedule = path.session_id.as_ref().and_then(|id| sessions.get(id));
            let kind = if let Some((stage, _, last_rehearsal)) = schedule {
                if stage != "complete" {
                    AgendaKind::Resume
                } else if path.due_at.is_some_and(|at| at <= now) {
                    due_count += 1;
                    AgendaKind::Review
                } else if actionable
                    && days_until_exam.is_some_and(|days| (0..=14).contains(&days))
                    && last_rehearsal.is_none_or(|at| local_day(at) < today)
                    && path.due_at.is_some_and(|due| {
                        !path.mastered || exam.is_some_and(|day| local_day(due) >= day)
                    })
                {
                    AgendaKind::Rehearse
                } else {
                    continue;
                }
            } else if actionable && !path.demonstrated {
                AgendaKind::Learn
            } else {
                continue;
            };
            candidates.push(Candidate {
                path,
                node,
                kind,
                required,
                explicit,
                selected_at: schedule.map_or(0, |(_, at, _)| *at),
            });
        }
        // Near an exam, reserve room for uncovered skills when the remaining
        // study blocks cannot fit both coverage and routine review.
        let unretained_only = uncovered_count.saturating_sub(unlearned_count);
        let work = unlearned_count as i64 * i64::from(AgendaKind::Learn.minutes())
            + (due_count + unretained_only) as i64 * i64::from(AgendaKind::Review.minutes());
        let squeezed = days_until_exam.is_some_and(|days| {
            (0..=14).contains(&days) && (days <= 2 || work > (days + 1) * i64::from(daily_minutes))
        });
        candidates.sort_by_key(|c| c.rank(squeezed));
        let mut remaining = daily_minutes;
        let mut items = Vec::new();
        for candidate in candidates.into_iter().take(16) {
            if remaining == 0 {
                break;
            }
            let minutes = candidate.kind.minutes().min(remaining);
            remaining -= minutes;
            items.push(candidate.item(minutes));
        }
        Ok(ExamAgenda {
            exam_date: metadata.exam_date,
            days_until_exam,
            daily_minutes,
            scheduled_minutes: daily_minutes - remaining,
            due_count,
            uncovered_count,
            items,
        })
    }
}
