// Executed in the real WKWebView of the separately identified QA build.
(async () => {
  const invoke = window.__TAURI_INTERNALS__.invoke;
  const finish = payload => invoke('plugin:event|emit_to', {
    target: { kind: 'WebviewWindow', label: 'main' }, event: 'melly-smoke-finished', payload,
  });
  function waitFor(description, get, timeoutMs = 5000) {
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
      }, timeoutMs);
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
    await click('Notes and connections');
    type(await element('[aria-label="Choose a project"] input'), 'Night sky');
    await click('Create project');
    await click('New note');
    const {folders} = await invoke('bootstrap');
    const projectId = folders.find(folder => folder.title === 'Night sky')?.id;
    if (!projectId) throw new Error('Project creation did not resume the requested study action.');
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
    const byTitle = (selector, title) => waitFor(title, () => [...document.querySelectorAll(selector)].find(e => e.textContent === title));
    await click('Offline Wikipedia');
    (await byTitle('.wiki-result strong', 'Night sky')).closest('button').click();
    (await byTitle('.wiki-result strong', 'Moon')).closest('button').click();
    await element('[data-reader-section="Motion"]');
    const image = await element('.archived-figure img');
    if (!image.src.startsWith('data:image/png;base64,')) throw new Error('Archived image did not resolve locally');
    (await byTitle('.reader-wiki .reader-inline-link', 'libration')).click();
    await waitFor('offline article hyperlink', () => document.querySelector('.reader-wiki')?.textContent.includes('The angle of view shifts slightly.'));
    await click('Library');
    await element('input[aria-label="Search library"]');
    await click('Lecture capture');
    await click('Paste a transcript');
    const capture = await element('[aria-label="Lecture capture"]');
    type(capture.querySelector('input[maxlength="100"]'), 'Attention seminar');
    type(capture.querySelector('textarea'), 'The attention output is a weighted sum of the values.');
    await click('Save transcript');
    const passage = await element('[data-passage-text]');
    if (!passage.textContent.includes('weighted sum')) throw new Error('Saved transcript did not open in the reader');
    passage.click();
    await click('Try it myself');
    const question = await element('.tutor-question');
    const numbers = /values are (\d+) and (\d+)/.exec(question.textContent);
    if (!numbers) throw new Error('The reader did not offer a worked transfer question');
    const calculated = (Number(numbers[1]) + 3 * Number(numbers[2])) / 4;
    type(await element('[aria-label="Passage practice"] textarea'), String(calculated));
    await click('Check my answer');
    await click('Save for review');
    await waitFor('recall saved', () => document.querySelector('[aria-label="Passage practice"]')?.textContent.includes('Saved for review'));
    await click('See learning evidence');
    await waitFor('worked evidence on the map', () => document.querySelector('.concept-state')?.textContent.includes('Demonstrated'));
    const detail = await invoke('knowledge_detail', {projectId, name:'Weighted sum'});
    const attempt = detail.evidence[0];
    if (attempt.firstAnswer !== String(calculated) || attempt.usedHint || detail.notes.length !== 1 || detail.concept.dueAt <= Date.now())
      throw new Error('First answer, future review, or note link missing');
    if (detail.sources[0].title !== 'Attention seminar.txt') throw new Error('Wrong transcript provenance');
    const mapSource = await waitFor('map source', () => [...document.querySelectorAll('.concept-map .study-list-row')].find(row => row.textContent.includes('Attention seminar.txt')));
    mapSource.click();
    await waitFor('exact transcript citation', () => document.querySelector('[aria-label="Selected passage actions"] q')?.textContent === detail.sources[0].quote);
    if (window.__MELLY_SMOKE_SURFACE__ === 'reader' || window.__MELLY_SMOKE_SURFACE__ === 'map') {
      await click('Try it myself');
      await labeledButton('See learning evidence');
      if (window.__MELLY_SMOKE_SURFACE__ === 'map') {
        await click('See learning evidence');
        await element('.concept-attempt summary');
      }
    } else {
      await click('Library');
      await element('input[aria-label="Search library"]');
      if (['catalog', 'editions'].includes(window.__MELLY_SMOKE_SURFACE__)) {
        await click('Download Wikipedia packs');
        await waitFor('live Kiwix catalog', () => document.querySelector('.wiki-collection'), 20000);
        if (!document.querySelector('.wiki-language summary')?.textContent.includes('All languages'))
          throw new Error('The catalog opened with a language restriction.');
        if (!document.querySelector('.wiki-catalog-filters > small')?.textContent.match(/[1-9]/))
          throw new Error('Missing the public catalog edition count.');
        if (window.__MELLY_SMOKE_SURFACE__ === 'editions') {
          (await element('.wiki-language summary')).click();
          const english = await waitFor('English language filter', () =>
            [...document.querySelectorAll('.wiki-language-options button')].find(button => button.querySelector('small')?.textContent === 'eng'), 20000);
          english.click();
          (await element('.wiki-complete input')).click();
          const card = await waitFor('full English Wikipedia', () => {
            const results = document.querySelector('.wiki-catalog-list[aria-busy="false"]');
            return [...(results?.querySelectorAll('.wiki-collection') || [])].find(item =>
              item.querySelector('strong')?.textContent === 'Wikipedia · English');
          }, 20000);
          card.querySelector('.wiki-edition summary').click();
          const illustrated = await waitFor('illustrated full English edition', () => {
            const options = card.querySelector('.wiki-edition-options');
            if (!options || options.querySelector('[role="status"]')) return null;
            return [...options.querySelectorAll('label')].find(label => label.textContent.includes('Full articles and images'))?.querySelector('input');
          }, 10000);
          illustrated.click();
          await waitFor('selected edition and download action', () =>
            card.querySelector('.wiki-edition summary').textContent.includes('Full articles and images') &&
            [...card.querySelectorAll('button:not(:disabled)')].some(button => button.textContent.trim() === 'Download'));
        }
      }
    }
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    samples.sort((a, b) => a - b);
    await finish({ ok: true, firstLibraryMs, searchDisplayMs, lookupMedianMs: samples[12], lookupP95Ms: samples[23], samples: samples.length, corpusSize, transcriptPractice: true });
  } catch (error) {
    await finish({ ok: false, error: String(error) });
  }
})();
