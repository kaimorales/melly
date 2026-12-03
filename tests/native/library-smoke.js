// Executed in the real WKWebView of the separately identified QA build.
(async () => {
  const invoke = window.__TAURI_INTERNALS__.invoke;
  const finish = payload => invoke('plugin:event|emit_to', {
    target: { kind: 'WebviewWindow', label: 'main' }, event: 'melly-smoke-finished', payload,
  });
  function waitFor(description, get) {
    const ready = get();
    if (ready) return Promise.resolve(ready);
    return new Promise((resolve, reject) => {
      const observer = new MutationObserver(() => {
        const value = get();
        if (value) {
          observer.disconnect();
          clearTimeout(timeout);
          resolve(value);
        }
      });
      const timeout = setTimeout(() => {
        observer.disconnect();
        reject(new Error('Timed out waiting for ' + description));
      }, 5000);
      observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    });
  }
  const element = selector => waitFor(selector, () => document.querySelector(selector));
  const labeledButton = label => waitFor(label, () => [...document.querySelectorAll('button')].find(
    btn => !btn.disabled && (btn.textContent.trim() === label || btn.getAttribute('aria-label') === label),
  ));
  async function click(label) {
    (await labeledButton(label)).click();
  }
  function type(input, value) {
    const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  try {
    if (!document.querySelector('.app.native')) throw new Error('Expected the native frontend');
    const libraryStart = performance.now();
    await click('Library');
    await element('input[aria-label="Search library"]');
    const firstLibraryMs = performance.now() - libraryStart;
    await click('Create a project');
    type(await element('[role="dialog"] input'), 'Night sky');
    await click('Create');
    const choice = await waitFor('new project selection', () => {
      const select = document.querySelector('select[aria-label="Library project"]');
      return select?.selectedOptions[0]?.textContent === 'Night sky' && select;
    });
    const projectId = choice.value;
    await click('Notes and connections');
    await click('New note');
    const phrase = 'The synthetic heliometer has twin lenses.';
    type(await element('section[aria-label="Save a passage"] textarea'), phrase);
    (await element('.study-check input')).click();
    type(await element('.study-field input'), 'How many lenses does the exercise instrument have?');
    await click('Save note');
    await waitFor('saved note', () => document.querySelector('.study-lead')?.textContent === phrase);
    const corpusSize = 256;
    for (let i = 1; i < corpusSize; i++) {
      await invoke('study_save_note', {
        projectId, input: {
          id: crypto.randomUUID(), expectedVersion: null, source: null,
          body: 'Synthetic observation ' + i + ': the telescope recorded a green star.', question: '',
        },
      });
    }
    await click('Library');
    const search = await element('input[aria-label="Search library"]');
    const searchStart = performance.now();
    type(search, 'heliometer');
    await waitFor('indexed note in library results', () => [...document.querySelectorAll('.library-row strong')].find(e => e.textContent === phrase));
    const searchDisplayMs = performance.now() - searchStart;

    const samples = [];
    for (let i = 0; i < 25; i++) {
      const begin = performance.now();
      const result = await invoke('study_notes', { projectId, queryText: 'heliometer', before: null });
      samples.push(performance.now() - begin);
      if (result.items.length !== 1 || result.items[0].body !== phrase) throw new Error('Native index returned unexpected results');
    }
    const result = await element('.library-results .library-row');
    result.click();
    await click('Practice now');
    type(await element('textarea[placeholder^="Explain it"]'), 'Two lenses.');
    await click('Compare with my explanation');
    await click('Good');
    await waitFor('saved review', () => [...document.querySelectorAll('h2')].find(e => e.textContent === 'Practice saved'));
    const remaining = await invoke('study_due', {projectId});
    if (remaining.length) throw new Error('Graded question remained in the due queue');
    await click('Library');
    await element('input[aria-label="Search library"]');
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    samples.sort((a, b) => a - b);
    await finish({ ok: true, firstLibraryMs, searchDisplayMs, lookupMedianMs: samples[12], lookupP95Ms: samples[23], samples: samples.length, corpusSize });
  } catch (error) {
    await finish({ ok: false, error: String(error) });
  }
})();
