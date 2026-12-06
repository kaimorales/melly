//! A course adopts a project explicitly. Existing projects remain available for adoption.
use crate::{
    projects::{project_directory, valid_id},
    storage::Store,
};
use anyhow::{Result, ensure};
use rusqlite::{OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Course {
    pub id: String,
    pub title: String,
    pub goal: String,
    pub exam_date: Option<String>,
    pub minutes: Option<u16>,
}
impl Course {
    pub(crate) fn validate(&self) -> Result<()> {
        valid_id(&self.id)?;
        ensure!(
            !self.title.trim().is_empty() && self.title.chars().count() <= 80,
            "Use a course name of up to 80 characters"
        );
        ensure!(
            self.goal.chars().count() <= 1000,
            "Shorten the learning goal to 1,000 characters"
        );
        ensure!(
            self.minutes.is_none_or(|m| (1..=1440).contains(&m)),
            "Use between 1 and 1,440 study minutes"
        );
        if let Some(value) = &self.exam_date {
            let parts: Vec<_> = value.split('-').collect();
            ensure!(
                parts.len() == 3
                    && parts[0].len() == 4
                    && parts[1].len() == 2
                    && parts[2].len() == 2
                    && parts.iter().all(|p| p.bytes().all(|c| c.is_ascii_digit())),
                "Enter a valid exam date"
            );
            let (year, month, day) = (
                parts[0].parse::<u32>()?,
                parts[1].parse::<usize>()?,
                parts[2].parse::<u32>()?,
            );
            let leap =
                year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400));
            let days = [
                0,
                31,
                28 + u32::from(leap),
                31,
                30,
                31,
                30,
                31,
                31,
                30,
                31,
                30,
                31,
            ];
            ensure!(
                year >= 1900 && (1..=12).contains(&month) && (1..=days[month]).contains(&day),
                "Enter a valid exam date"
            );
        }
        Ok(())
    }
    pub(crate) fn write(&self, db: &rusqlite::Connection, id: &str) -> Result<()> {
        db.execute("INSERT INTO course_profiles(project_id,goal,exam_date,minutes) VALUES(?1,?2,?3,?4) ON CONFLICT(project_id) DO UPDATE SET goal=excluded.goal,exam_date=excluded.exam_date,minutes=excluded.minutes",params![id,self.goal,self.exam_date,self.minutes])?;
        Ok(())
    }
}
fn course(row: &Row<'_>) -> rusqlite::Result<Course> {
    Ok(Course {
        id: row.get(0)?,
        title: row.get(1)?,
        goal: row.get(2)?,
        exam_date: row.get(3)?,
        minutes: row.get(4)?,
    })
}
impl Store {
    pub(crate) fn initialize_courses(&self) -> Result<()> {
        self.conn.execute_batch("CREATE TABLE IF NOT EXISTS course_profiles(project_id TEXT PRIMARY KEY REFERENCES folders(id) ON DELETE CASCADE,goal TEXT NOT NULL DEFAULT '',exam_date TEXT,minutes INTEGER,opened INTEGER NOT NULL DEFAULT 0);")?;
        self.conn.execute_batch(crate::course_plan::SCHEMA)?;
        self.conn.execute_batch(crate::course_workspace::SCHEMA)?;
        Ok(())
    }
    pub(crate) fn export_course_profiles(&self, folder: Option<&str>) -> Result<Vec<Course>> {
        Ok(self.conn.prepare("SELECT f.id,f.title,c.goal,c.exam_date,c.minutes FROM course_profiles c JOIN folders f ON f.id=c.project_id WHERE ?1 IS NULL OR f.id=?1")?.query_map([folder],course)?.collect::<rusqlite::Result<_>>()?)
    }
    pub fn course(&self, id: &str) -> Result<Course> {
        self.ensure_active_project(id)?;
        Ok(self.conn.query_row("SELECT f.id,f.title,c.goal,c.exam_date,c.minutes FROM course_profiles c JOIN folders f ON f.id=c.project_id WHERE f.id=?1",[id],course)?)
    }
    pub fn courses(&self) -> Result<Vec<Course>> {
        Ok(self.conn.prepare("SELECT f.id,f.title,c.goal,c.exam_date,c.minutes FROM course_profiles c JOIN folders f ON f.id=c.project_id LEFT JOIN project_state p ON p.folder_id=f.id WHERE coalesce(p.archived,0)=0 AND coalesce(p.deleting,0)=0 ORDER BY c.opened DESC,f.title COLLATE NOCASE LIMIT 500")?.query_map([],course)?.collect::<rusqlite::Result<_>>()?)
    }
    pub fn save_course(&self, mut item: Course, create: bool) -> Result<Course> {
        item.title = item.title.trim().into();
        item.goal = item.goal.trim().into();
        item.validate()?;
        let tx = self.conn.unchecked_transaction()?;
        if create {
            let previous:Option<String>=tx.query_row("SELECT f.title FROM folders f JOIN course_profiles c ON c.project_id=f.id WHERE f.id=?1",[&item.id],|r|r.get(0)).optional()?;
            if let Some(title) = previous {
                ensure!(title == item.title, "A different course uses this ID");
            } else {
                tx.execute(
                    "INSERT INTO folders(id,title) VALUES(?1,?2)",
                    params![item.id, item.title],
                )?;
                project_directory(&self.project_root()?, &item.id)?;
            }
        } else {
            self.ensure_active_project(&item.id)?;
            tx.execute(
                "UPDATE folders SET title=?2 WHERE id=?1",
                params![item.id, item.title],
            )?;
        }
        item.write(&tx, &item.id)?;
        tx.execute("UPDATE course_profiles SET opened=1+(SELECT coalesce(max(opened),0) FROM course_profiles) WHERE project_id=?1",[&item.id])?;
        tx.commit()?;
        Ok(item)
    }
    pub fn open_course(&self, id: &str) -> Result<()> {
        self.ensure_active_project(id)?;
        ensure!(self.conn.execute("UPDATE course_profiles SET opened=1+(SELECT coalesce(max(opened),0) FROM course_profiles) WHERE project_id=?1",[id])?==1,"Course no longer available");
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn adopted_course_reopens_and_restores_without_enrolling_other_projects() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let path = tmp.path().join("melly.sqlite3");
        let db = Store::open(&path)?;
        let adopted = db.create_project("Mechanics")?;
        let other = db.create_project("Unrelated files")?;
        assert!(db.courses()?.is_empty());
        let profile = Course {
            id: adopted.id.clone(),
            title: "Intro Physics".into(),
            goal: "Explain why a cart accelerates.".into(),
            exam_date: Some("2028-02-29".into()),
            minutes: Some(25),
        };
        db.save_course(profile.clone(), false)?;
        let mut invalid = profile.clone();
        invalid.exam_date = Some("2027-02-29".into());
        assert!(db.save_course(invalid, false).is_err());
        let same = db.course(&adopted.id)?;
        assert_eq!(same.exam_date, profile.exam_date);
        assert_eq!(db.folder(&other.id)?.title, "Unrelated files");
        drop(db);
        let db = Store::open(&path)?;
        assert_eq!(db.courses()?.len(), 1);
        let backup = db.backup(Some(&adopted.id), |path| Ok(std::fs::read(path)?))?;
        db.restore_backup(backup)?;
        let restored = db
            .courses()?
            .into_iter()
            .find(|c| c.id != adopted.id)
            .expect("restored course");
        assert_eq!(
            (
                restored.title,
                restored.goal,
                restored.exam_date,
                restored.minutes
            ),
            (
                profile.title,
                profile.goal,
                profile.exam_date,
                profile.minutes
            )
        );
        Ok(())
    }
}
