# Melly

Melly is a Mac app for learning a course or investigating a question. Start with **Home** for your study activity and classes, open any class for streaming **Chats**, **Practice tests**, **Roadmap**, and **Files**.

## Try a course

1. From **Home**, review your 16-week study activity graph and class progress, start a 1-click **Daily warmup** (**Start warmup**, prioritizing upcoming exams and due reviews), click **New class**, or drop a PDF, slides, or lecture notes into the window. Each class appears in the collapsible **Classes** sidebar with its nested **Chats** and bottom-pinned **Settings**.
2. Open a class to land on its **Hub**, where you can ask anything in the central composer, jump into the **Up next** topic (**Study in chat** or **Take a quiz**), launch a 5-question quiz or 10-question **Practice exam**, or reopen past **Chats** and **Practice tests**.
3. In **Chat**, Melly streams replies live with validated file citations (`CourseCitation`), **Show file** / **Hide file** split-view with a companion file picker and automatic current-page diagram vision on open PDFs, pasted or uploaded screenshot/diagram attachments, **Quiz me** to generate a practice test from the conversation or concept, and **New chat**.
4. In **Practice tests**, answer mixed multiple-choice and short-answer test sheets grounded in your class files, check feedback, **Retest missed** questions on weak spots, ask a follow-up question in chat, or export blank worksheets and answer keys with **Save as PDF**.
5. In **Files**, choose **Study this page** or **Study this file** in the reader to open a source-scoped class chat, save notes, or import readings, slides, transcripts (WebVTT, SRT, or plain text up to 2 MiB), and local audio/video lecture recordings (up to 1 GiB) with saved playback position and timestamped notes. Attached transcripts stay distinct from learner notes; automatic transcription and recording new lectures are not included in this course workspace.
6. Open **Roadmap** for your course-wide skill tree, progress, and due reviews. Melly generates an inspectable, editable skill tree from your files (parts, chapters, and major sections for textbooks; syllabus headings, objectives, slides, and notes for classes), keeping editable display labels separate from stable concept and evidence keys. You can add, rename, move, group, remove, and set prerequisites; inspect syllabus assessment scope and prerequisites with **What the syllabus says**; ask Melly about the plan and preview proposed edits before clicking **Apply changes**; undo plan changes; and start a topic chat or quiz directly from any node.
7. When an exam date and daily study budget are set, **Roadmap** also builds a deterministic daily agenda (**Learn**, **Resume**, **Review**, and **Rehearse** before an exam) using local calendar days without modifying the separate FSRS spaced-repetition schedule. Independent application (`Demonstrated`) establishes readiness to continue to dependent skills, while green `Retained` status requires delayed independent evidence; due reviews stay visible even on previously retained skills.

The small Intro Physics source collection under [tests/fixtures/intro-physics](tests/fixtures/intro-physics) can be used to try this flow. The included answer key tests source isolation.

## Models and privacy

Choose the lesson model under **Settings → Lesson tutor**. Configured Ollama and local OpenAI-compatible servers can work offline, including Qwen. Melly also supports the existing explicitly selected cloud connections. The app does not download or host an inference runtime.

Course organization, text extraction, indexing, citations and progress live on the Mac. Requests send bounded excerpts. A remote tutor requires consent for the selected course, model and endpoint. A connection failure leaves progress available for retry. Model output cannot invoke coding tools, change a file or choose a progression state. Keychain retains credentials.

OCR can miss handwriting, and text extraction can lose equations, layout, tables and figure meaning. Use the original to check them. A validated citation points to a real passage. Model explanations and grades can still be wrong. Melly’s educational efficacy has not yet been measured in a learner trial.

## Install and develop

Use Node 22.12 or newer, stable Rust and the Xcode Command Line Tools on macOS. Install dependencies with `npm ci`. Quit Melly before running `npm run install:local`. The installer replaces the single app at `/Applications/Melly.app` and preserves the production profile and Keychain.

| Command | Purpose |
| --- | --- |
| `npm run dev` | Run the native desktop app with hot reload |
| `npm run web` | Open the labeled synthetic browser preview |
| `npm run check` | Run TypeScript, Rust formatting and Clippy checks |
| `npm test` | Run installer, Rust and browser regressions |
| `npm run test:native` | Exercise an isolated Mac webview, native backend and disposable profile |
| `npm run build` / `npm run verify:app` | Build and verify the locally signed app bundle |

Install Chromium once with `npx playwright install chromium`. The browser suite exercises the current course UI and a separate historical compatibility fixture. Neither uses personal accounts or chats.

## Project references

- [Product direction](PRODUCT.md) and [research-to-design notes and pilot protocol](docs/research-to-design.md)
- [Repository audit and course contracts](docs/course-architecture.md), [underlying architecture](docs/architecture.md) and [IPC reference](docs/contracts.md)
- [Verification record](docs/verification.md), [provider protocols](docs/providers.md), [authentication](docs/auth.md) and [installation and updates](docs/updates.md)

The earlier wiki, chat, graph and coding workspaces are preserved at `checkpoint/pre-course-refoundation-1ed446e`. Upgrading leaves downloaded archives and historical profile data on disk. Settings retains portable JSON backup and restore with a 160 MiB aggregate decoded content limit (256 MiB encoded); exporting a course with a large lecture recording reports an actionable size error rather than silently discarding the recording.
