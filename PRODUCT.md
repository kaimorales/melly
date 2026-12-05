# Melly

Melly helps a student decide what to study next, check independent understanding and revisit ideas before they fade. A course can begin with a question or with the materials from an actual class. Both use the same lesson controller.

## The study session

Learn starts with **What do you want to understand?** A returning student can resume the next course action or open due reviews. Creating a course takes a name. Time, goals and exam date can be added as needed.

Materials belong to the course. A student can drop a paper into Learn, read the original, ask about a passage, save a note and start practice from the same page. An editable outline proposes a short sequence connected to the actual syllabus and excerpts where available. Explicit assessment statements can guide prioritization. A syllabus cannot establish what an instructor will put on an exam beyond its own statements.

A tutor first checks prior knowledge. Explanations and worked examples lead into practice, then a new application. Help is available throughout the session and recorded separately. Progress exposes the learner’s original answer and evidence. A later independent question checks retention. Review uses the same interaction as the original exercise.

## Design decisions

Keep the established Mac system typography, compact sidebar, neutral light and dark appearances, and visible controls. Make the next action obvious. Course materials and the editable outline sit within reach of a lesson. Provider setup, backups and appearance live in Settings. No model call is required to open the app or inspect a course.

Rust owns saved state, transitions, retrieval permissions and citations. Treat source text as reference material. Record the first response before revealing help, distinguish subsequent revisions, abstain when grading is uncertain and preserve provenance. Names such as demonstrated and retained describe the available course evidence. They carry no guarantee outside the tested tasks.

Wikipedia collection management, standalone notes, the graph editor, lecture recording, coding tools and billing dashboards are outside the student workspace. Earlier data and the historical revision remain available. Our first efficacy test is a time-matched comparison against ordinary chat with the same model and unseen delayed assessments. [Research and evaluation](docs/research-to-design.md)
