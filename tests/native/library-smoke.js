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
  async function checkWikipediaSelection(previewOnly) {
    const title = 'Computer architecture';
    const name = 'Architecture notebook';
    await click('Download Wikipedia packs');
    type(await element('input[aria-label="Find a Wikipedia pack"]'), title);
    await click('Choose articles');
    const dialog = await element('.wiki-article-dialog');
    const result = await waitFor('English Wikipedia search result for ' + title, () =>
      dialog.querySelector('input[type="checkbox"][aria-label="Computer architecture"]') || dialog.querySelector('[role="alert"]'), 20000);
    if (result.getAttribute('role') === 'alert') throw new Error('Article search failed: ' + result.textContent);
    result.click();
    type(dialog.querySelector('label.field input'), name);
    if (previewOnly) {
      await labeledButton('Save 1 article');
      return {selected:1};
    }
    await click('Save 1 article');
    const shelf = await waitFor('new single-article pack', () =>
      document.querySelector('.wiki-browser h3')?.textContent === name || dialog.querySelector('[role="alert"]'), 25000);
    if (shelf !== true) throw new Error('Could not save the selection: ' + shelf.textContent);
    const packs = await invoke('wiki_packs');
    const pack = packs.find(item => item.title === name);
    if (!pack || pack.articles !== 1 || !pack.bytes)
      throw new Error('The saved native pack did not contain exactly one article.');
    const listed = await invoke('wiki_browse', {packId:pack.id, after:null});
    if (listed.next || listed.items.length !== 1 || listed.items[0].title !== title)
      throw new Error('The native index returned an article outside the selection.');
    const row = await waitFor('selected article on the offline shelf', () =>
      [...document.querySelectorAll('.wiki-browser .wiki-result strong')].find(item => item.textContent === title));
    row.closest('button').click();
    const sections = await waitFor('selected offline article in the reader', () => {
      if (document.querySelector('.reader-page-head h1')?.textContent !== title) return false;
      const content = [...document.querySelectorAll('.reader-wiki [data-reader-section]')]
        .filter(section => section.querySelector('[data-passage-text]')?.textContent.trim());
      return content.length > 1 && content.length;
    });
    return {articles:pack.articles, bytes:pack.bytes, sections};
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
    let articleSelection;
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
      if (['selection','picker'].includes(window.__MELLY_SMOKE_SURFACE__)) {
        articleSelection = await checkWikipediaSelection(window.__MELLY_SMOKE_SURFACE__ === 'picker');
      } else if (['catalog', 'editions'].includes(window.__MELLY_SMOKE_SURFACE__)) {
        await click('Download Wikipedia packs');
        const subjectSearch = await element('input[aria-label="Find a Wikipedia pack"]');
        const subject = name => document.querySelector('button[aria-label="Inspect ' + name + '"]');
        await waitFor('live English subject packs', () =>
          ['Computer science','Mathematics','Chemistry','Physics'].every(subject), 20000);
        if (!document.querySelector('.wiki-language summary')?.textContent.includes('English'))
          throw new Error('The subject catalog did not open in English.');
        if (window.__MELLY_SMOKE_SURFACE__ === 'editions') {
          type(subjectSearch, 'computer science');
          await waitFor('filtered subject results', () => subject('Computer science') && !subject('Chemistry'));
          subject('Computer science').click();
          const details = await element('[aria-label="Computer science"]');
          const edition = name => [...details.querySelectorAll('input[type="radio"]')].find(input =>
            input.getAttribute('aria-label')?.startsWith(name + ' · '));
          const hasDownloadSize = input => {
            const size = input?.getAttribute('aria-label')?.split(' · ').at(-1);
            if (!size || !/^\d+(?:[.,]\d+)? [GMK]iB$/.test(size)) return false;
            return [...details.querySelectorAll('button:not(:disabled)')].some(button => button.textContent.trim() === 'Download ' + size);
          };
          const full = await waitFor('subject entry count, full text and its size', () => {
            const input = edition('Full articles');
            return /[0-9][0-9,]* archive entries/.test(details.textContent) && input?.checked && hasDownloadSize(input) && input;
          });
          const illustrated = await waitFor('illustrated Computer science edition', () => edition('Full articles and images'));
          illustrated.click();
          await waitFor('illustrated subject size', () => illustrated.checked && !full.checked && hasDownloadSize(illustrated));
          full.click();
          await click('Show sample articles');
          const sample = await waitFor('sample titles from the selected pack', () =>
            details.querySelector('.wiki-samples li') || details.querySelector('.wiki-samples [role="alert"]'), 25000);
          if (sample.getAttribute('role') === 'alert') throw new Error('Sample titles failed: ' + sample.textContent);
          details.scrollIntoView({block:'center'});
        }
      }
    }
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    samples.sort((a, b) => a - b);
    await finish({ ok: true, firstLibraryMs, searchDisplayMs, lookupMedianMs: samples[12], lookupP95Ms: samples[23], samples: samples.length, corpusSize, transcriptPractice: true, articleSelection });
  } catch (error) {
    await finish({ ok: false, error: String(error) });
  }
})();
