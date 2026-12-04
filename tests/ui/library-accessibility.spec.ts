import { expect, test, type Page } from '@playwright/test';

async function mainLibrary(page: Page) {
  await expect(page.getByLabel('Conversation')).toBeVisible();
  const button = page.getByRole('button', {name:'Library', exact:true});
  if (!await button.isVisible()) await page.getByRole('button', {name:'Show sidebar'}).click();
  await button.focus();
  await button.press('Enter');
}

test('keyboard source selection preserves an unsent question and restores focus', async ({page}) => {
  await page.goto('/tests/ui/legacy.html');
  const composer = page.getByRole('textbox', {name:'Message'});
  await composer.fill('Draft only. Which passage explains rotation?');
  const trigger = page.getByRole('button', {name:'Learning sources', exact:true});
  await trigger.focus();
  await trigger.press('Enter');
  const dialog = page.getByRole('dialog', {name:'Learning sources'});
  const wiki = dialog.getByRole('checkbox', {name:'Offline Wikipedia', exact:true});
  await expect(wiki).toBeFocused();
  await expect(dialog.getByRole('checkbox', {name:'Project files',exact:true})).toBeDisabled();
  await wiki.press('Space');
  await expect(wiki).toBeChecked();
  const done = dialog.getByRole('button', {name:'Done'});
  await done.focus(); await done.press('Enter');
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute('aria-pressed','true');
  await expect(composer).toHaveValue('Draft only. Which passage explains rotation?');
  await expect(page.getByRole('button', {name:'Send message'})).toBeEnabled();
  await expect(page.getByLabel('Conversation')).toHaveCount(0);
});

test('narrow offline library can search an installed pack and attach a note to the chosen project', async ({page,context,baseURL}) => {
  const unexpected: string[] = [];
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === new URL(baseURL!).origin) return route.continue();
    unexpected.push(route.request().url()); return route.abort();
  });
  await page.setViewportSize({width:390,height:760});
  await page.goto('/tests/ui/legacy.html');
  await page.getByRole('button',{name:'Try an example'}).click();
  await mainLibrary(page);
  await page.getByRole('combobox',{name:'Library project'}).selectOption('');
  await page.getByRole('button',{name:'Download Wikipedia packs'}).click();
  await page.getByRole('button', {name:/^Inspect Astronomy/}).click();
  const astronomy = page.getByRole('region', {name:/^Astronomy/});
  await astronomy.getByRole('button', {name:/^Download /}).click();
  await expect(astronomy.getByRole('button', {name:'Browse', exact:true})).toBeVisible();
  await context.setOffline(true);
  await page.getByRole('button',{name:'Back',exact:true}).click();
  const search = page.getByRole('searchbox',{name:'Search library'});
  await expect(search).toBeFocused();
  await search.fill('Tidal');
  const result = page.getByRole('button',{name:/Tidal locking/}).first();
  await result.focus(); await result.press('Enter');
  await expect(page.getByRole('region',{name:'Tidal locking',exact:true}).first()).toBeFocused();
  const select = page.getByRole('button',{name:/Select passage in/}).first();
  await select.focus(); await select.press('Enter');
  await page.getByRole('button',{name:'Add note'}).click();
  await page.getByRole('region',{name:'Choose a project'}).getByRole('button',{name:'Writing',exact:true}).click();
  await page.getByLabel('Your note').fill('Copied this idea into my own words.');
  await page.getByRole('button',{name:'Save note',exact:true}).click();
  await expect(page.getByText('Copied this idea into my own words.',{exact:true}).first()).toBeVisible();
  await page.getByRole('button',{name:'Go back'}).click();
  await expect(page.getByRole('heading',{name:'Tidal locking',exact:true})).toBeVisible();
  const excerpt = page.getByLabel('Selected passage actions').locator('q');
  await expect(excerpt).toContainText('Tidal locking');
  const quote = await excerpt.textContent();
  await page.getByText(/Notes on this article ·/).click();
  await page.getByRole('button',{name:/Copied this idea into my own words/}).click();
  await expect(page.getByRole('heading',{name:'Your note',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Go back'}).click();
  await expect(excerpt).toHaveText(quote!);
  await page.getByRole('button',{name:'Connections',exact:true}).click();
  await expect(page.getByRole('button',{name:/Copied this idea/})).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  expect(unexpected).toEqual([]);
});

test('late project results stay out of the new project and idle reading stays offline', async ({page}) => {
  await page.goto('/tests/ui/legacy.html');
  await page.getByRole('button',{name:'Try an example'}).click();
  await page.evaluate(async () => {
    const {mockBackend} = await import('/src/mock-backend.ts');
    const original = mockBackend.invoke.bind(mockBackend);
    const saved = window as unknown as {releaseFileSearch:()=>void; libraryCommands:string[]};
    saved.libraryCommands = [];
    mockBackend.invoke = async (command, args) => {
      saved.libraryCommands.push(command);
      if (command === 'library_find_files' && args?.query === 'old project') {
        await new Promise<void>(resolve => { saved.releaseFileSearch = resolve; });
        return [{title:'Old project passage',kind:'file',id:'older',locator:'lines:1-1',quote:'Old text'}];
      }
      return original(command, args);
    };
  });
  await mainLibrary(page);
  const project = page.getByRole('combobox',{name:'Library project'});
  await project.selectOption({label:'Astronomy'});
  const input = page.getByRole('searchbox',{name:'Search library'});
  await input.fill('old project');
  await page.waitForFunction(() => 'releaseFileSearch' in window);
  await project.selectOption({label:'Writing'});
  await input.fill('second project');
  await page.evaluate(() => (window as unknown as {releaseFileSearch:()=>void}).releaseFileSearch());
  await expect(page.getByText(/No matching passages/)).toBeVisible();
  await expect(page.getByText('Old project passage',{exact:true})).toHaveCount(0);
  await page.clock.install();
  const reads = () => page.evaluate(() => (window as unknown as {libraryCommands:string[]}).libraryCommands.filter(c => c.startsWith('wiki_') || c.startsWith('library_')));
  const atRest = await reads();
  await page.clock.fastForward(60_000);
  expect(await reads()).toEqual(atRest);
  expect(atRest).not.toContain('wiki_catalog');
  expect(atRest).not.toContain('wiki_subject_catalog');
});

test('returning from a draft excerpt focuses its original button and leaves the question intact', async ({page}) => {
  await page.goto('/tests/ui/legacy.html');
  await page.getByRole('button',{name:'Try an example'}).click();
  await mainLibrary(page);
  await page.getByRole('combobox',{name:'Library project'}).selectOption({label:'Astronomy'});
  await page.getByRole('button',{name:/field-notes.md/}).first().click();
  await page.getByRole('button',{name:/Select passage in/}).first().click();
  await page.getByRole('button',{name:'Ask',exact:true}).click();
  await page.getByLabel('Your question').fill('An unfinished reading question.');
  await page.getByRole('button',{name:'Open full chat'}).click();
  const composer = page.getByRole('textbox',{name:'Message'});
  await expect(composer).toHaveValue('An unfinished reading question.');
  await composer.fill('How does this relate to my paper?');
  const chip = page.getByRole('button',{name:'Open selected passage in field-notes.md'});
  await chip.focus(); await chip.press('Enter');
  await expect(page.getByLabel('Selected passage actions')).toBeVisible();
  await page.getByRole('button',{name:'Back',exact:true}).focus();
  await page.keyboard.press('Enter');
  await expect(chip).toBeFocused();
  await expect(composer).toHaveValue('How does this relate to my paper?');
});
