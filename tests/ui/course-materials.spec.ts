import { expect, test } from '@playwright/test';

test('course sources can be corrected, cited, prioritized and removed from a proposed outline', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('main').getByRole('button', { name: 'Create a course', exact: true }).click();
  const create = page.getByRole('dialog', { name: 'Create a course' });
  await create.getByRole('textbox', { name: 'Course name' }).fill('Mechanics');
  await create.getByRole('button', { name: 'Create course', exact: true }).click();

  await page.getByRole('button', { name: 'Materials', exact: true }).click();
  await page.getByRole('button', { name: 'Add files…' }).click();
  const syllabus = page.getByRole('combobox', { name: 'Type of Course syllabus.md' });
  await expect(syllabus).toHaveValue('syllabus');
  await page.getByRole('button', { name: 'Add files…' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'already in this course' })).toBeVisible();

  await syllabus.selectOption('disputed');
  await expect(page.getByText('Excluded from lesson prompts and practice.')).toBeVisible();
  await syllabus.selectOption('syllabus');
  await page.getByRole('button', { name: 'Materials', exact: true }).click();
  await page.getByRole('button', { name: 'Lesson outline' }).click();
  const outline = page.getByRole('region', { name: 'Lesson outline', exact: true });
  await expect(outline.getByText('The first assessment covers net force and acceleration.')).toBeVisible();
  await outline.getByRole('button', { name: 'Course syllabus.md', exact: true }).click();
  const reader = page.getByRole('dialog', { name: 'Course syllabus.md' });
  await expect(reader.locator('blockquote')).toHaveText(
    'The first assessment covers net force and acceleration.',
  );
  await reader.getByRole('button', { name: 'Close dialog' }).click();

  await outline.getByRole('button', { name: 'Edit outline' }).click();
  await outline.getByRole('button', { name: 'Move Predict changes in velocity up' }).click();
  await expect(outline.getByRole('textbox', { name: 'Topic 1', exact: true })).toHaveValue(
    'Predict changes in velocity',
  );
  await outline.getByRole('textbox', { name: 'Topic 2', exact: true }).fill('Explain a new scenario');
  await outline.getByRole('button', { name: 'Save outline', exact: true }).click();
  await expect(outline.getByRole('button', { name: 'Explain a new scenario', exact: true })).toBeVisible();
  const item = outline.getByRole('listitem').filter({ hasText: 'Explain a new scenario' });
  await expect(item.getByRole('button', { name: 'View source' })).toHaveCount(0);
});
