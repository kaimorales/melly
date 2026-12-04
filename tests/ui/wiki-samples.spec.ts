import { expect, test } from '@playwright/test';

test('article samples load on request for the selected edition and ignore an earlier edition response', async ({page}) => {
  const textEdition = '9cc3be27-1d9b-4007-8ca3-000000000001';
  const imageEdition = '9cc3be27-1d9b-4007-8ca3-000000000002';
  await page.route('**/src/wiki-preview.ts*', async route => {
    const response = await route.fetch();
    const source = await response.text();
    const marker = 'switch (command) {';
    expect(source).toContain(marker);
    const fixture = `
      if (command === 'wiki_subject_catalog') {
        const base = {collection:'wikipedia_en_physics',title:'Physics by Wikipedia',description:'Sample physics articles.',
          language:'eng',date:'2026-01-01',articleCount:12, previewUrl:'https://browse.library.kiwix.org/content/physics-test'};
        return [
          {...base,id:'${textEdition}',edition:'nopic',pictures:false,bytes:1024},
          {...base,id:'${imageEdition}',edition:'maxi',pictures:true,bytes:2048},
        ];
      }
      if (command === 'wiki_pack_examples') {
        window.__sampleCalls = [...(window.__sampleCalls || []), args.id];
        if (args.id === '${textEdition}') return new Promise(resolve => {
          window.__releaseText = () => resolve(['Text-only sample']);
        });
        if (window.__sampleCalls.length === 2) throw new Error('Preview server unavailable');
        return ['Momentum', 'Friction'];
      }
    `;
    await route.fulfill({response,body:source.replace(marker,fixture + marker)});
  });
  await page.goto('/tests/ui/legacy.html');
  await page.getByRole('button', {name:'Open learning library'}).click();
  await page.getByRole('button', {name:'Download Wikipedia packs',exact:true}).click();
  await page.getByRole('button', {name:'Inspect Physics',exact:true}).click();
  const detail = page.getByRole('region', {name:'Physics',exact:true});
  const show = detail.getByRole('button', {name:'Show sample articles'});
  const samples = detail.getByRole('region', {name:'Sample articles',exact:true});
  const calls = () => page.evaluate(() => Reflect.get(window,'__sampleCalls') || []);
  expect(await calls()).toEqual([]);

  await show.click();
  await expect(samples.getByRole('status')).toHaveText('Looking up article titles…');
  await expect.poll(calls).toEqual([textEdition]);
  await detail.getByRole('radio', {name:/Full articles and images/}).check();
  await expect(samples).toHaveCount(0);
  await show.click();
  await expect(samples.getByRole('alert')).toContainText('Preview server unavailable');
  await expect(detail.getByRole('link', {name:'Preview articles online'})).toBeVisible();
  await samples.getByRole('button', {name:'Retry samples'}).click();
  await expect(samples.getByRole('listitem')).toHaveText(['Momentum','Friction']);
  await page.evaluate(async () => {
    Reflect.get(window,'__releaseText')();
    await new Promise(resolve => requestAnimationFrame(resolve));
  });
  await expect(samples.getByRole('listitem')).toHaveText(['Momentum','Friction']);
  await detail.getByRole('button', {name:'Hide sample articles'}).click();
  await show.click();
  await expect(samples.getByRole('listitem')).toHaveText(['Momentum','Friction']);
  expect(await calls()).toEqual([textEdition, imageEdition, imageEdition]);
});
