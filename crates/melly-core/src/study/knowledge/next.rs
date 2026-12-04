use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

#[derive(Debug, Serialize)]
pub struct NextConcept {
    name: String,
    reason: &'static str,
}

/// Only computed for the project's unfiltered map. Each successful lookup short-circuits.
pub(super) fn next_concept(
    db: &Connection,
    project: &str,
    now: i64,
) -> rusqlite::Result<Option<NextConcept>> {
    let due = db
        .query_row(
            "SELECT c.name FROM study_notes n JOIN concept_notes c ON c.note=n.id
         WHERE n.project_id=?1 AND n.due_at<=?2 ORDER BY n.due_at,c.name LIMIT 1",
            params![project, now],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(name) = due {
        return Ok(Some(NextConcept {
            name,
            reason: "A linked question is due for review.",
        }));
    }
    let gap = db
        .query_row(
            "SELECT name FROM concepts WHERE project=?1 AND state='learning'
        ORDER BY last_attempt,name LIMIT 1",
            [project],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(name) = gap {
        return Ok(Some(NextConcept {
            name,
            reason: "Revisit the reasoning from your last attempts.",
        }));
    }
    // A suggested or unrelated edge never counts as a demonstrated prerequisite.
    let reachable = db.query_row(
        "SELECT c.name FROM concepts c JOIN concept_edges e ON e.project=c.project AND e.child=c.name
         JOIN concepts p ON p.project=c.project AND p.name=e.parent
         WHERE c.project=?1 AND c.state IN ('unexplored','encountered') AND e.relation='prerequisite' AND e.suggested=0
         GROUP BY c.name HAVING min(p.state IN ('demonstrated','retained'))=1
         ORDER BY EXISTS(SELECT 1 FROM knowledge_goals g WHERE g.project=?1 AND g.name=c.name) DESC,c.name LIMIT 1",
        [project], |row| row.get(0)).optional()?;
    Ok(reachable.map(|name| NextConcept {
        name,
        reason: "You have demonstrated its confirmed prerequisites.",
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::Store;

    #[test]
    fn recommends_only_after_all_confirmed_prerequisites_are_demonstrated() -> anyhow::Result<()> {
        let db = Store::memory()?;
        let project = db.create_folder("Study")?.id;
        for (name, state) in [
            ("Scaling", "demonstrated"),
            ("Adding", "encountered"),
            ("Weighted sum", "unexplored"),
        ] {
            db.conn.execute(
                "INSERT INTO concepts(project,name,state) VALUES(?1,?2,?3)",
                [&project, name, state],
            )?;
        }
        for parent in ["Scaling", "Adding"] {
            db.conn.execute("INSERT INTO concept_edges VALUES(?1,?2,'Weighted sum','prerequisite','Worked example',0)", [&project,parent])?;
        }
        assert!(next_concept(&db.conn, &project, 5)?.is_none());
        db.conn.execute(
            "UPDATE concepts SET state='retained' WHERE project=?1 AND name='Adding'",
            [&project],
        )?;
        assert_eq!(
            next_concept(&db.conn, &project, 5)?.unwrap().name,
            "Weighted sum"
        );
        db.conn.execute(
            "UPDATE concepts SET state='learning' WHERE project=?1 AND name='Scaling'",
            [&project],
        )?;
        assert_eq!(
            next_concept(&db.conn, &project, 5)?.unwrap().name,
            "Scaling"
        );
        Ok(())
    }
}
