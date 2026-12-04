# Melly

Melly is a Mac app for learning a course or investigating a question. Start with what you want to understand, bring your own sources, and practice until you can apply the idea without help. Learn, Progress and Review share the same saved lesson and evidence.

## Try a course

1. Open Melly. Enter a topic under **What do you want to understand?**, or click **Create a course** and give it a name. An exam date, a capability goal and minutes per session are optional. Existing project collections can be adopted here.
2. Choose **Materials** and add files, or drop them in the window. The original is retained. A course can use notes, a syllabus, PDF slides, PowerPoint slides, papers, practice sets and supported images. Check the classifications, especially for keys or disputed material. Select a source to inspect its original context.
3. Open **Learn → Lesson outline**. Inspect the sources, move a topic up, or edit the proposal. **Suggest outline** asks the selected tutor for another proposal. Select a topic or click **Start lesson**.
4. Give your own answer to the starting question. A lesson can move through a worked example, a practice question and an independent application. Ask a follow-up, request a hint or reveal the worked answer when needed. The original response is saved separately from help and revisions.
5. In **Progress**, choose **Evidence** beside a concept to inspect the actual answers. In **Review**, reopen due questions. When you return to the app, **Resume course** picks up saved work.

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

The earlier wiki, chat, graph and coding workspaces are preserved at `checkpoint/pre-course-refoundation-1ed446e`. Upgrading leaves downloaded archives and historical profile data on disk. Settings retains backup and restore.
