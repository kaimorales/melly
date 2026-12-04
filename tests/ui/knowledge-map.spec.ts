import { expect, test, type Page } from '@playwright/test';

async function openProject(page: Page) {
  await page.goto('/tests/ui/legacy.html');
  await page.getByRole('button',{name:'Try an example'}).click();
  await page.getByRole('button',{name:'Project options for Astronomy'}).click();
  await page.getByRole('menuitem',{name:'Open library'}).click();
}

test('a local transcript becomes a searchable source, a connected concept, and a navigable study goal', async ({page}) => {
  await openProject(page);
  await page.getByRole('button',{name:'Lecture capture'}).click();
  await expect(page.getByRole('button',{name:'Record lecture…'})).toBeDisabled();
  await page.getByLabel('Lecture title').fill('Synthetic optics lecture');
  await page.getByRole('button',{name:'Paste a transcript'}).click();
  await page.getByLabel('Transcript',{exact:true}).fill('A heliometer splits the image using a divided objective.\nAngular separation is measured by translating the halves.');
  await page.getByRole('button',{name:'Save transcript'}).click();
  await expect(page.getByRole('heading',{name:'Synthetic optics lecture.txt'})).toBeVisible();
  await page.getByText('A heliometer splits the image using a divided objective.',{exact:true}).click();
  await page.getByRole('button',{name:'Connections',exact:true}).click();
  await page.getByRole('button',{name:'Link to a concept'}).click();
  await page.getByRole('searchbox',{name:'Find a concept'}).fill('Heliometry');
  await page.getByRole('button',{name:'Add “Heliometry”'}).click();
  await expect(page.getByText('No attempts recorded yet.')).toBeVisible();
  await expect(page.getByRole('button',{name:/Synthetic optics lecture.txt/})).toBeVisible();
  await page.getByRole('button',{name:'Connect concepts',exact:true}).click();
  await page.getByRole('combobox',{name:'Relationship'}).selectOption('prerequisite');
  await page.getByRole('textbox',{name:'Concept',exact:true}).fill('Stellar parallax');
  await page.getByLabel('Why they connect').fill('A split objective can measure two small apparent positions.');
  await page.getByRole('button',{name:'Save connection'}).click();
  await page.getByRole('button',{name:/Prepares you for.*Stellar parallax/}).click();
  await page.getByRole('button',{name:'Set as learning goal'}).click();
  const path = page.locator('.concept-path');
  await expect(path.locator('li')).toHaveCount(2);
  await expect(path.locator('li').first()).toContainText('Heliometry');
  await path.getByRole('button',{name:'Heliometry'}).click();
  await page.getByRole('button',{name:/Synthetic optics lecture.txt/}).click();
  await expect(page.getByLabel('Selected passage actions')).toContainText('divided objective');
  await page.getByRole('button',{name:'Library',exact:true}).click();
  await page.getByRole('searchbox',{name:'Search library'}).fill('divided objective');
  await expect(page.getByRole('button',{name:/Synthetic optics lecture.txt/})).toBeVisible();
  await page.getByLabel('Library project').selectOption({label:'Writing'});
  await page.getByRole('searchbox',{name:'Search library'}).fill('divided objective');
  await expect(page.getByRole('button',{name:/Synthetic optics lecture.txt/})).toHaveCount(0);
});

test('suggested prerequisites can be explored and accepted, and the project diagram opens their evidence', async ({page}) => {
  await openProject(page);
  await page.getByRole('button',{name:'Knowledge map',exact:true}).click();
  await page.getByRole('button',{name:'Explore self-attention'}).click();
  const branch = page.locator('.concept-branches li').filter({hasText:'Weighted sum'});
  await branch.getByText('Why this connection?').click();
  await branch.getByRole('button',{name:'Accept connection'}).click();
  await expect(branch).not.toContainText('Suggested');
  await page.getByRole('button',{name:'Back',exact:true}).click();
  await page.getByRole('button',{name:'Diagram',exact:true}).click();
  await page.getByLabel('Project concept diagram').getByRole('button',{name:/Weighted sum/}).click();
  await expect(page.getByRole('heading',{name:'Weighted sum',exact:true})).toBeVisible();
  await expect(page.getByText('No attempts recorded yet.')).toBeVisible();
});

test('a question about progress names its source and reopens the correct concept', async ({page}) => {
  await openProject(page);
  await page.getByRole('button',{name:'Knowledge map',exact:true}).click();
  await page.getByRole('button',{name:'Explore self-attention'}).click();
  await page.getByRole('button',{name:'Ask about my progress'}).click();
  await expect(page.getByRole('textbox',{name:'Message'})).toHaveValue(/Self-attention/);
  await expect(page.locator('.folder-consent')).toContainText('learning history');
  await page.getByRole('button',{name:'Send message'}).click();
  await page.getByRole('button',{name:'Open source Self-attention'}).first().click();
  await expect(page.getByRole('heading',{name:'Self-attention',exact:true})).toBeVisible();
  await expect(page.getByText('No attempts recorded yet.')).toBeVisible();
});

test('the goal path includes prerequisites outside a crowded diagram', async ({page}) => {
  await openProject(page);
  const projectId = await page.getByLabel('Library project').inputValue();
  await page.evaluate(async projectId => {
    const url = performance.getEntriesByType('resource').find(entry => /\/src\/mock-backend\.ts(?:\?|$)/.test(entry.name))!.name;
    const {mockBackend} = await import(url);
    const connect = (from: string, relation: string) => mockBackend.invoke('knowledge_connect', {
      projectId, edge: {from, to: 'Z goal', relation, reason: 'Connect to goal', suggested: false},
    });
    for (let i = 0; i < 60; i++) await connect('Neighbor ' + i, 'related');
    await connect('Z prerequisite', 'prerequisite');
    await mockBackend.invoke('knowledge_set_goal', {projectId, name: 'Z goal'});
  }, projectId);
  await page.getByRole('button',{name:'Knowledge map',exact:true}).click();
  await page.getByRole('button',{name:'Show path'}).click();
  await expect(page.locator('.concept-path button')).toHaveText(['Z prerequisite', 'Z goal']);
});
