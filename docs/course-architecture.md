# Refoundation audit and implementation

The baseline was commit `1ed446e`. The pre-course workspace is recoverable from `checkpoint/pre-course-refoundation-1ed446e`. Existing production databases, archive files and Keychain items retain their identities.

| Baseline | Course workspace |
| --- | --- |
| App.tsx opened chat. LibraryHome, LearningWorkspace and the reader exposed distinct discovery, capture, discussion and practice flows. | CourseApp opens Learn. A topic and a course with files both use CourseRoom, CourseSession, Progress and Review. The browser test fixture retains the old interface for compatibility checks. |
| ReaderPractice and reader-exercise selected from five authored attention families or a generic passage prompt. | The default path requests a subject-specific lesson from the chosen tutor. Rust validates and persists a diagnostic, explanation, worked example, practice, transfer and unseen review with precommitted rubrics. |
| Project files, local PDF/OCR, reader navigation, excerpt search and portable snapshots already existed. | Courses adopt a project ID. A class can be created from scratch or attached to an existing project. The source surface adds classification, duplicate handling, explicit limitations and page/line citations. |
| KnowledgeMap and StudyPractice already tracked immutable first answers, amendments, help and spaced practice. | The lesson controller writes into that evidence model. Progress exposes supporting answers in a linear course path. Review enters the same exercise UI. |
| The desktop also offered Wiki downloads, lecture capture, graph editing, linked-project coding and usage dashboards. | These surfaces are outside course navigation. A native IPC allowlist rejects legacy chat execution, code changes, wiki management and direct assessment writes from the course window. Historical code and user data are preserved. |
| Providers, Keychain, cancellation, backup, native window and Rust storage were shared infrastructure. | The course startup command reads course and provider metadata without loading chat history. The existing routes and adapters stay in service. Course proposals run without tools. Remote material sharing requires consent tied to course, provider, endpoint and model. |

## Durable contract

The project folder owns the course profile. Course creation commits the profile and folder together. The profile contains the optional goal, exam date and time budget. The two import entry points share per-file progress and outcomes. An import accepts up to 32 files at once, with a 20 MiB per-file limit. PDFs and PPTX presentations support up to 500 pages or slides. Scanned PDF extraction attempts on-device OCR on up to 20 pages per document. Original files remain available for visual inspection.

Source roles, outline entries, sessions and exercise rounds use stable IDs. A saved plan contains the initial criteria and expected values. The exercise cursor identifies the current question. Actions referring to a previous cursor fail.

All progression and assessment writes happen in Rust. The renderer can request an action and submit text. The selected tutor can propose bounded JSON. Neither sets progress labels directly. Model calls are initiated by a learner action. Reading, reopening and navigating courses require no inference. Local general knowledge is identified when a course has no source evidence.

The first answer is frozen before grading or disclosing help requested alongside that answer. Subsequent assistance, revisions and assessments remain distinct. A delayed review uses an unseen exercise. Later reviews need fresh questions. Reopening a course reads its committed stage and next action. Copies restored from a backup receive new identities, including rewritten source and attempt references. Legacy backups without course fields can still be read.

Core modules are `courses.rs`, `course_materials`, `course_tutor`, and `study/lesson`. Native commands in `src-tauri/src/course*` bind the React surfaces to the store and existing providers. `src/course-preview.ts` and `course-materials-preview.ts` are synthetic browser fixtures. The desktop never falls back to them.

## Boundaries

Study prompts use bounded course excerpts, original document references and the established provider connection. Key-marked and disputed sources are excluded from lesson retrieval. Missing or replaced sources can invalidate a proposed citation. Citation validation checks the identity and passage, while source entailment and grading quality still require evaluation.

Originals remain accessible when extraction loses layout, equations or images. A model may report a conflict. An instructor or learner can also mark a source disputed. Automatic comprehensive contradiction detection and reliable visual interpretation of documents are open problems. No predicted exam coverage is implied by the order of topics.

The previous architecture and IPC reference retain implementation details for legacy data and the historical workspace. This document describes the active student-facing entry points.
