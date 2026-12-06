// In the QA WKWebView. Source drop tickets, provider HTTP, PDFKit and SQLite use
// the native paths; the provider's teaching and questions are authored fixtures.
(async () => {
  const invoke = window.__TAURI_INTERNALS__.invoke;
  const emit = (event, payload) =>
    invoke('plugin:event|emit_to', {
      target: { kind: 'WebviewWindow', label: 'main' },
      event,
      payload,
    });
  async function until(description, get) {
    const deadline = Date.now() + 14000;
    do {
      const value = get();
      if (value) return value;
      await new Promise((resolve) => setTimeout(resolve, 40));
    } while (Date.now() < deadline);
    const alerts = [...document.querySelectorAll('[role="alert"]')]
      .map((e) => e.textContent)
      .join(' / ');
    const buttons = [...document.querySelectorAll('button:not(:disabled)')]
      .map((e) => e.textContent.trim() || e.getAttribute('aria-label'))
      .join(', ');
    throw Error(
      'Waiting for ' +
        description +
        '. ' +
        alerts +
        '; current buttons: ' +
        buttons.slice(0, 450),
    );
  }
  const waitText = (text, selector = 'body') =>
    until(text, () =>
      document.querySelector(selector)?.textContent.includes(text),
    );
  const button = (label, parent = document) =>
    until(label, () =>
      [...parent.querySelectorAll('button:not(:disabled)')].find(
        (e) =>
          e.textContent.trim() === label ||
          e.getAttribute('aria-label') === label,
      ),
    );
  const click = async (label, parent) => (await button(label, parent)).click();
  const element = (selector) =>
    until(selector, () => document.querySelector(selector));
  const type = (input, value) => {
    const proto =
      input instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const section = (text) => waitText(text, '.course-session');
  try {
    await element('#course-topic');
    if (window.__MELLY_SMOKE_PHASE__ === 'first') {
      for (const command of ['bootstrap', 'start_chat', 'knowledge_update']) {
        let blocked = false;
        try {
          await invoke(command, {});
        } catch (e) {
          blocked = String(e).includes('unavailable in the learning workspace');
        }
        if (!blocked) throw Error('Legacy action reached dispatch: ' + command);
      }
      await emit('course-smoke-drop', null);
      const dialog = await element('[role="dialog"]');
      type(
        await element('input[placeholder="Intro Physics"]'),
        'Intro Physics',
      );
      const materialProgress = new Set();
      const progressObserver = new MutationObserver(() => {
        const status = document.querySelector(
          '.course-materials p[role="status"]',
        );
        if (status?.getClientRects().length)
          materialProgress.add(status.textContent.trim());
      });
      progressObserver.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
      });
      await click('Create course', dialog);
      await until('the creation dialog closes', () => !dialog.isConnected);
      await until(
        'five indexed materials',
        () =>
          document.querySelectorAll('.course-material-list>li').length === 5,
      );
      await waitText('5 added.', '.course-import-result');
      await emit('course-smoke-drop', null);
      await waitText('5 already in this course.', '.course-import-result');
      progressObserver.disconnect();
      if (
        ![...materialProgress].some((status) => /^\d+ of 5 · .+/.test(status))
      )
        throw Error(
          'No visible per-file import progress: ' +
            [...materialProgress].join(', '),
        );
      if (document.querySelectorAll('.course-material-list>li').length !== 5)
        throw Error('Duplicate drop changed the file count');
      const course = (await invoke('courses'))[0];
      const files = await invoke('course_materials', { projectId: course.id });
      if (
        files.length !== 5 ||
        !files.some((f) => f.file.name === 'Lecture-slides.pdf') ||
        !files.some((f) => f.role === 'answer_key')
      )
        throw Error('Missing native imports or answer-key classification');
      const plan = await invoke('course_study_plan', { projectId: course.id });
      if (!plan.nodes.some((n) => n.label === 'Explain net force' && n.sources.length))
        throw Error('No sourced syllabus objective');
      await click('Learn', document.querySelector('nav'));
      await click('Study plan');
      const skill = await until('sourced skill', () =>
        [...document.querySelectorAll('.plan-node')].find((item) => item.textContent.includes('Explain net force')),
      );
      skill.click();
      await click('Study skill', await element('.plan-inspect'));
      await section('Starting question');
      // Explicitly freeze a learner response before requesting assistance.
      type(await element('#course-answer'), 'It speeds up.');
      await click('Get a hint');
      await section('Your first response');
      await section('It speeds up.');
      await section('Hint');
      await click('Continue lesson');
      await section('Worked example');
      await section('Synthetic worked example');
      // The fixture explicitly cites the slide: verify its original page via native reader.
      const citation = await until('slide citation', () =>
        [...document.querySelectorAll('.course-citation')].find((b) =>
          b.textContent.includes('Lecture-slides.pdf'),
        ),
      );
      citation.click();
      await until('cited slide page', () =>
        document
          .querySelector('.course-source-dialog')
          ?.textContent.match(/Page\s+[12]\s+of\s+2/i),
      );
      const sourceDialog = await element('.course-source-dialog');
      const sourcePage = Number(
        sourceDialog.textContent.match(/Page\s+([12])\s+of\s+2/i)[1],
      );
      const saved = await invoke('course_lesson', {
        projectId: course.id,
        concept: 'Explain net force',
      });
      if (
        !saved.sources.some(
          (s) =>
            s.title.includes('Lecture-slides.pdf') &&
            s.locator === 'page:' + sourcePage,
        )
      )
        throw Error('Reader reopened a different page than the saved citation');
      await element(
        '.course-source-body img[alt="Original page ' + sourcePage + '"]',
      );
      await click('Close dialog', sourceDialog);
      await emit('melly-smoke-finished', {
        ok: true,
        phase: 'first',
        files: files.length,
        groundedOutline: true,
        importDialogClosed: true,
        visibleFileProgress: true,
        duplicatesReported: 5,
        slideCitationPage: sourcePage,
        firstAnswer: 'It speeds up.',
        savedStage: 'teach',
      });
    } else {
      await click('Continue learning');
      await section('Synthetic worked example');
      await click('Try it myself');
      await section('Practice');
      await click('Get a hint');
      await section('Hint');
      type(await element('#course-answer'), '4');
      await click('Check my answer');
      await section('Correct');
      await section('Help used');
      await click('Try a fresh problem');
      await section('Independent application');
      type(await element('#course-answer'), '3');
      await click('Check my answer');
      await section('Correct');
      await click('Continue');
      await section('Scheduled for retrieval');
      await click('See progress');
      await click('Evidence for Explain net force');
      await waitText('It speeds up.', '.course-evidence');
      await waitText('Assisted', '.course-evidence');
      await waitText('Independent', '.course-evidence');
      const course = (await invoke('courses'))[0];
      const progress = await invoke('course_progress', {
        projectId: course.id,
      });
      const target = progress.concepts.find(
        (c) => c.name === 'Explain net force',
      );
      if (
        target.attempts !== 3 ||
        target.state !== 'demonstrated' ||
        target.dueAt <= Date.now()
      )
        throw Error('Missing course evidence or schedule');
      await emit('melly-smoke-finished', {
        ok: true,
        phase: 'resume',
        resumed: 'teach',
        attempts: 3,
        scheduled: true,
        independentTransfer: true,
      });
    }
  } catch (e) {
    await emit('melly-smoke-finished', { ok: false, error: String(e) });
  }
})();
