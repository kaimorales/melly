import { expect, test, type Page } from '@playwright/test';

async function openAstronomy(page: Page) {
  await page.goto('/tests/ui/legacy.html');
  await page.getByRole('button', {name:'Try an example'}).click();
  await page.getByRole('button', {name:'Project options for Astronomy'}).click();
  await page.getByRole('menuitem', {name:'Open library'}).click();
  await expect(page.getByLabel('Library project')).toHaveValue(/.+/);
}

async function installPack(page: Page) {
  await page.getByRole('button', {name:'Download Wikipedia packs'}).click();
  await page.getByRole('button', {name:/^Inspect Astronomy/}).click();
  const astronomy = page.getByRole('region', {name:/^Astronomy/});
  await astronomy.getByRole('button', {name:/^Download /}).click();
  await expect(astronomy.getByRole('button', {name:'Browse', exact:true})).toBeVisible();
  await page.getByRole('button', {name:'Back',exact:true}).click();
}

test('an offline article can join a study project without losing the selected passage', async ({page}) => {
  await openAstronomy(page);
  await installPack(page);
  await page.getByLabel('Library project').selectOption('');
  await page.getByRole('searchbox', {name:'Search library'}).fill('Tidal');
  await page.getByRole('button', {name:/Tidal locking/}).first().click();
  const passage = 'The Moon rotates once per orbit, keeping approximately the same hemisphere turned toward Earth.';
  await page.getByText(passage, {exact:true}).first().click();
  await page.getByRole('button', {name:'Study in a project'}).click();
  await page.getByRole('region', {name:'Choose a project'}).getByRole('button', {name:'Astronomy',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Tidal locking'})).toBeVisible();
  await expect(page.getByLabel('Selected passage actions').locator('q')).toHaveText(passage);
  await expect(page.getByRole('button',{name:'Study in a project'})).toHaveCount(0);
  await page.locator('.reader-back').click();
  await expect(page.getByRole('searchbox', {name:'Search library'})).toHaveValue('Tidal');
});

test('download, read, discuss and return from the inline answer citation', async ({page}) => {
  await openAstronomy(page);
  await installPack(page);
  await page.getByRole('searchbox', {name:'Search library'}).fill('Tidal');
  await page.getByRole('button', {name:/Tidal locking/}).first().click();
  const passage = page.getByText('The Moon rotates once per orbit, keeping approximately the same hemisphere turned toward Earth.', {exact:true});
  await passage.click();
  await page.getByRole('button', {name:'Ask',exact:true}).click();
  const tutor = page.getByRole('complementary',{name:'Passage tutor'});
  await expect(tutor.getByLabel('Your question')).toBeFocused();
  await expect(page.locator('.reader-viewport').getByText('The Moon rotates once per orbit, keeping approximately the same hemisphere turned toward Earth.',{exact:true})).toBeVisible();
  await tutor.getByLabel('Your question').fill('What does once per orbit mean?');
  await tutor.getByRole('button', {name:'Send question'}).click();
  await tutor.getByRole('button', {name:'Open source Tidal locking'}).first().click();
  await expect(page.getByRole('heading',{name:'Tidal locking',exact:true})).toBeVisible();
  await expect(page.getByLabel('Selected passage actions')).toContainText('same hemisphere');
  await expect(tutor.getByLabel('Reading conversation')).toContainText('What does once per orbit mean?');
  await tutor.getByRole('button',{name:'Save explanation',exact:true}).click();
  await expect(tutor.getByRole('button',{name:'Saved',exact:true})).toBeDisabled();

});

test('connect a paper note to an exact project-file passage and practice without a model', async ({page}) => {
  await openAstronomy(page);
  await page.getByRole('button', {name:/Tracking lunar craters.pdf/}).click();
  await page.getByRole('button', {name:'Next page'}).click();
  await page.getByRole('button', {name:'Text',exact:true}).click();
  await page.locator('[data-passage-text]').first().click();
  await page.getByRole('button', {name:'Try it myself'}).click();
  await page.getByRole('button',{name:'Write my own question'}).click();
  await page.getByLabel('Your explanation (optional)').fill('Tycho stays visible while the shadows change.');
  await page.getByLabel('Question to revisit').fill('What stayed in view across the sketches?');
  await page.getByRole('button', {name:'Save note',exact:true}).click();
  await page.getByRole('searchbox', {name:'Find a related passage'}).fill('shadow');
  await page.locator('.study-suggestion').filter({hasText:'field-notes.md'}).filter({hasText:'shadow'}).getByRole('button', {name:/Connect passage/}).click();
  await page.getByRole('button', {name:/Linked by you.*field-notes/}).click();
  await page.getByRole('button', {name:'Open passage',exact:true}).click();
  await expect(page.getByLabel('Selected passage actions')).toContainText('shadow');
  await page.getByRole('button', {name:'Connections',exact:true}).click();
  await page.getByRole('button', {name:/Tycho stays visible/}).click();
  await page.getByRole('button', {name:'Practice now'}).click();
  await expect(page.getByLabel('Recall practice')).not.toContainText('The boundary between daylight');
  await page.getByLabel('Your answer',{exact:true}).fill('The same crater.');
  await page.getByRole('button', {name:'Compare with source'}).click();
  await expect(page.getByLabel('Recall practice')).toContainText('The boundary between daylight');
  await page.getByRole('button', {name:'Good',exact:true}).click();
  await expect(page.getByRole('heading', {name:'Practice saved'})).toBeVisible();
  await expect(page.getByLabel('Recall practice')).toContainText('Next review');
});

test('project choice limits library results and ordinary chat launches with no pack search', async ({page}) => {
  const commands: string[] = [];
  await page.route('**/src/mock-backend.ts*', async route => {
    const response=await route.fetch();
    const original=await response.text();
    await route.fulfill({response, body:original.replace('let result;', 'window.dispatchEvent(new CustomEvent("mock-command",{detail:command})); let result;')});
  });
  await page.exposeFunction('recordLibraryCommand',(c:string) => commands.push(c));
  await page.addInitScript(() => window.addEventListener('mock-command',e => (window as unknown as {recordLibraryCommand:(x:string)=>void}).recordLibraryCommand((e as CustomEvent<string>).detail)));
  await openAstronomy(page);
  await page.getByRole('searchbox', {name:'Search library'}).fill('Tycho');
  await expect(page.getByRole('button',{name:/field-notes.md · Lines/}).first()).toBeVisible();
  await page.getByLabel('Library project').selectOption({label:'Writing'});
  await page.getByRole('searchbox', {name:'Search library'}).fill('Tycho');
  await expect(page.getByText('No matching passages.',{exact:false})).toBeVisible();
  expect(commands).not.toContain('wiki_catalog');
  expect(commands).not.toContain('wiki_subject_catalog');
});
