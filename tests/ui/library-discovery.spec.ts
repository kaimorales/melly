import { expect, test } from '@playwright/test';

test('a fresh Library shows its activities and creates a project in place for the chosen action', async ({page}) => {
  await page.setViewportSize({width:390,height:760});
  await page.goto('/tests/ui/legacy.html');
  const draft = page.getByRole('textbox',{name:'Message'});
  await draft.fill('Keep this unfinished thought.');
  await page.getByRole('button',{name:'Open learning library'}).click();
  const directory = page.getByRole('navigation',{name:'Library activities'});
  for (const name of ['Download Wikipedia packs','Offline Wikipedia','Papers and files','Lecture capture','Notes and connections','Practice','Knowledge map']) {
    await expect(directory.getByRole('button',{name,exact:true})).toBeVisible();
  }
  await page.mouse.move(0,0);
  const packs = directory.getByRole('button',{name:'Download Wikipedia packs',exact:true});
  await expect(packs.locator('.library-action-arrow')).toBeVisible();
  await expect(directory.locator('.library-action-list').filter({has:page.getByRole('button',{name:'Download Wikipedia packs',exact:true})})).toHaveCSS('border-top-style','solid');
  await expect(packs).toHaveCSS('text-decoration-line','none');
  await expect(page.getByRole('button',{name:'Ask the library'})).toBeVisible();
  await directory.getByRole('button',{name:'Practice',exact:true}).click();
  const chooser = page.getByRole('region',{name:'Choose a project'});
  await expect(chooser.getByRole('heading',{name:'Practice'})).toBeVisible();
  await chooser.getByLabel('Project name').fill('Astronomy notebook');
  await chooser.getByRole('button',{name:'Create project'}).click();
  await expect(page.getByRole('heading',{name:'Ready to practice'})).toBeVisible();
  await page.getByRole('button',{name:'Go back'}).click();
  await expect(page.getByLabel('Library project').locator('option:checked')).toHaveText('Astronomy notebook');
  await page.getByRole('button',{name:'Go back'}).click();
  await expect(draft).toHaveValue('Keep this unfinished thought.');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test('choosing an existing project opens its papers and Back returns to the file list', async ({page}) => {
  await page.goto('/tests/ui/legacy.html');
  await page.getByRole('button',{name:'Try an example'}).click();
  await page.getByRole('button',{name:'Library',exact:true}).click();
  await page.getByLabel('Library project').selectOption('');
  await page.getByRole('button',{name:'Papers and files',exact:true}).click();
  await page.getByRole('region',{name:'Choose a project'}).getByRole('button',{name:'Astronomy',exact:true}).click();
  const files = page.getByRole('region',{name:'Papers and files'});
  await expect(files.getByRole('button',{name:'Open a file…'})).toBeVisible();
  await files.getByRole('button',{name:'Tracking lunar craters.pdf',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Tracking lunar craters.pdf'})).toBeVisible();
  await page.getByRole('button',{name:'Go back'}).click();
  await expect(files).toBeVisible();
  await page.getByRole('button',{name:'Go back'}).click();
  await expect(page.getByLabel('Library project').locator('option:checked')).toHaveText('Astronomy');
});

test('the first project can be created for papers with its suggested name', async ({page}) => {
  await page.goto('/tests/ui/legacy.html');
  await page.getByRole('button',{name:'Open learning library'}).click();
  await page.getByRole('button',{name:'Papers and files'}).click();
  const name = page.getByRole('textbox',{name:'Project name'});
  await expect(name).toHaveValue('My library');
  await expect(name).toBeFocused();
  expect(await name.evaluate((field: HTMLInputElement) => field.value.slice(field.selectionStart!,field.selectionEnd!))).toBe('My library');
  await page.getByRole('button',{name:'Create project'}).click();
  await expect(page.getByRole('button',{name:'Open a file…'})).toBeVisible();
  await page.getByRole('button',{name:'Go back'}).click();
  await expect(page.getByLabel('Library project').locator('option:checked')).toHaveText('My library');
});

test('a Library search with local matches can find packs for the same topic', async ({page}) => {
  await page.goto('/tests/ui/legacy.html');
  await page.getByRole('button',{name:'Try an example'}).click();
  await page.getByRole('button',{name:'Project options for Astronomy'}).click();
  await page.getByRole('menuitem',{name:'Open library'}).click();
  await page.getByRole('searchbox',{name:'Search library'}).fill('lunar');
  await expect(page.getByRole('button',{name:/Tracking lunar craters.pdf/}).first()).toBeVisible();
  await page.getByRole('button',{name:'Find a Wikipedia pack'}).click();
  await expect(page.getByRole('searchbox',{name:'Find a Wikipedia pack'})).toHaveValue('lunar');
  await page.getByRole('button',{name:'Go back'}).click();
  await expect(page.getByRole('searchbox',{name:'Search library'})).toHaveValue('lunar');
});
