use super::*;
use rusqlite::Connection;

impl Workspace {
    pub(crate) fn backup_validate(
        &self,
        owner: &str,
        file_owners: &HashMap<&str, &str>,
    ) -> Result<()> {
        ensure!(
            self.history.len() <= MAX_HISTORY
                && self.fingerprint.len() <= 64
                && self
                    .change_summary
                    .as_ref()
                    .is_none_or(|summary| summary.len() <= 512),
            "Invalid study plan revision"
        );
        crate::projects::valid_id(&self.revision)?;
        for nodes in std::iter::once(self.baseline.as_slice())
            .chain(std::iter::once(self.current.nodes.as_slice()))
            .chain(self.history.iter().map(|s| s.nodes.as_slice()))
        {
            validate_nodes(nodes)?;
            ensure!(
                nodes
                    .iter()
                    .flat_map(|n| &n.sources)
                    .all(|source| file_owners.get(source.id.as_str()) == Some(&owner)),
                "A study-plan citation is outside its course"
            );
        }
        for snapshot in std::iter::once(&self.current).chain(&self.history) {
            ensure!(
                snapshot.hidden.len() <= 4 * MAX_NODES,
                "Too many removed study skills"
            );
            for id in &snapshot.hidden {
                crate::projects::valid_id(id)?;
            }
        }
        Ok(())
    }

    pub(crate) fn remove_missing_files(&mut self, included: &HashSet<&str>) {
        safe_sources(&mut self.baseline, included);
        safe_sources(&mut self.current.nodes, included);
        for snapshot in &mut self.history {
            safe_sources(&mut snapshot.nodes, included);
        }
    }

    pub(crate) fn restore(
        &mut self,
        db: &Connection,
        project: &str,
        files: &HashMap<String, String>,
    ) -> Result<()> {
        // Material node IDs derive from the headings and course identity. Recompute them
        // before refreshing so manual edits still apply to the restored source tree.
        let mut nodes = HashMap::<String, String>::new();
        let mut assigned = HashSet::new();
        while nodes.len() < self.baseline.len() {
            let previously_mapped = nodes.len();
            for node in &self.baseline {
                if nodes.contains_key(&node.id) {
                    continue;
                }
                let parent = node.parent_id.as_ref().map(|id| nodes.get(id));
                if parent.is_some_and(|id| id.is_none()) {
                    continue;
                }
                let mut id =
                    extract::heading_id(project, parent.flatten().map(String::as_str), &node.label);
                while !assigned.insert(id.clone()) {
                    id = Uuid::new_v4().to_string();
                }
                nodes.insert(node.id.clone(), id);
            }
            ensure!(
                previously_mapped < nodes.len(),
                "Invalid restored study plan nesting"
            );
        }
        for snapshot in std::iter::once(&self.current).chain(&self.history) {
            for id in snapshot.nodes.iter().map(|n| &n.id).chain(&snapshot.hidden) {
                nodes.entry(id.clone()).or_insert_with(|| {
                    let mut id = Uuid::new_v4().to_string();
                    while !assigned.insert(id.clone()) {
                        id = Uuid::new_v4().to_string();
                    }
                    id
                });
            }
        }

        let remap = |collection: &mut Vec<PlanNode>| {
            for node in collection {
                node.id.clone_from(&nodes[&node.id]);
                if let Some(id) = &mut node.parent_id {
                    id.clone_from(&nodes[id]);
                }
                for id in &mut node.prerequisite_ids {
                    id.clone_from(&nodes[id]);
                }
                for source in &mut node.sources {
                    source.id.clone_from(&files[&source.id]);
                }
            }
        };
        remap(&mut self.baseline);
        for snapshot in std::iter::once(&mut self.current).chain(&mut self.history) {
            remap(&mut snapshot.nodes);
            snapshot.hidden = snapshot.hidden.iter().map(|id| nodes[id].clone()).collect();
        }
        self.revision = Uuid::new_v4().to_string();
        self.fingerprint.clear();
        db.execute(
            "INSERT INTO course_study_plans(project,workspace) VALUES(?1,?2)",
            params![project, serde_json::to_string(self)?],
        )?;
        Ok(())
    }
}
