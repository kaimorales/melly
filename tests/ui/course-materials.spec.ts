import { expect, test } from '@playwright/test';

test('course sources can be corrected, cited, prioritized and renamed in a study plan', async ({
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
  await page.getByRole('button', { name: 'Study plan', exact: true }).click();
  const plan = page.getByRole('region', { name: 'Study plan', exact: true });
  await plan.getByText('What the syllabus says', { exact: true }).click();
  await expect(plan.getByText('The first assessment covers net force and acceleration.')).toBeVisible();
  await plan.getByRole('button', { name: 'Course syllabus.md', exact: true }).click();
  const reader = page.getByRole('dialog', { name: 'Course syllabus.md' });
  await expect(reader.locator('blockquote')).toHaveText(
    'The first assessment covers net force and acceleration.',
  );
  await reader.getByRole('button', { name: 'Close dialog' }).click();

  const tree = plan.getByRole('navigation', { name: 'Skills in learning order' });
  await tree.getByRole('button', { name: /Predict changes in velocity/ }).click();
  const inspector = plan.getByRole('region', { name: 'Selected skill' });
  await inspector.getByRole('button', { name: 'Edit skill' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit skill' });
  await edit.getByLabel('Place before').selectOption({ label: 'Explain net force' });
  await edit.getByLabel('Skill name').fill('Explain a new scenario');
  await edit.getByRole('button', { name: 'Save skill' }).click();
  await expect(tree.getByRole('button').first()).toContainText('Explain a new scenario');
  await expect(inspector.getByRole('button', { name: /Course syllabus.md/ })).toBeVisible();
  await plan.getByRole('button', { name: 'Undo last plan change' }).click();
  await expect(tree.getByRole('button').first()).toContainText('Explain net force');
});
