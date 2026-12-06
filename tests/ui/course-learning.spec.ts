import { expect, test } from '@playwright/test';

test('a topic launches a lesson, preserves the first answer and schedules review', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'What do you want to understand?' })).toBeVisible();
  await page.getByRole('textbox', { name: 'What do you want to understand?' }).fill('Forces and motion');
  await page.getByRole('button', { name: 'Start learning' }).click();
  await expect(page.getByText('Starting question', { exact: true })).toBeVisible();
  await page.getByLabel('Your response', { exact: true }).fill('It keeps moving.');
  await page.getByRole('button', { name: 'Get a hint' }).click();
  await expect(page.getByText('It keeps moving.', { exact: true })).toBeVisible();
  await expect(page.getByText('Help used on this question.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Continue lesson' }).click();
  await expect(page.getByRole('heading', { name: 'Worked example' })).toBeVisible();
  await page.getByLabel('Ask a follow-up').fill('Why does mass matter?');
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Why does mass matter?' })).toBeVisible();
  await page.getByRole('button', { name: 'Try it myself' }).click();
  await page.getByLabel('Your response', { exact: true }).fill('3');
  await page.getByRole('button', { name: 'Check my answer' }).click();
  await page.getByRole('button', { name: 'Try a fresh problem' }).click();
  await expect(page.getByText('Independent application', { exact: true })).toBeVisible();
  await page.getByLabel('Your response', { exact: true }).fill('10');
  await page.getByRole('button', { name: 'Check my answer' }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('button', { name: 'See progress' }).click();
  await expect(page.getByText(/Demonstrated · 3 attempts/)).toBeVisible();
  await page.getByRole('button', { name: 'Evidence for Forces and motion' }).click();
  await expect(page.getByRole('blockquote').filter({ hasText: 'It keeps moving.' })).toBeVisible();
  await page.getByRole('button', { name: 'Review', exact: true }).click();
  await expect(page.getByText('Your next review is', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Melly home' }).click();
  await expect(page.getByText('Next review on', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'View progress', exact: true }).click();
  await page.getByRole('button', { name: 'Evidence for Forces and motion' }).click();
  const attempt = page
    .getByRole('article')
    .filter({ has: page.getByRole('blockquote').filter({ hasText: /^10$/ }) });
  await attempt.getByRole('button', { name: 'Flag feedback' }).click();
  await attempt.getByLabel('What should be checked?').fill('The question leaves the direction unspecified.');
  await attempt.getByRole('button', { name: 'Save flag' }).click();
  await expect(attempt.getByText(/Needs checking/)).toBeVisible();
  await expect(attempt.getByText(/Original assessment · correct/)).toBeVisible();
  await expect(attempt.getByText(/The question leaves the direction unspecified/)).toBeVisible();
  await expect(page.getByText(/Review due · 3 attempts/)).toBeVisible();
  await page.getByRole('button', { name: 'Review', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Start review' })).toBeVisible();
});
test('a response written after a worked example stays assisted across revisions', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('textbox', { name: 'What do you want to understand?' }).fill('Acceleration');
  await page.getByRole('button', { name: 'Start learning' }).click();
  await expect(page.getByRole('button', { name: 'Show worked answer' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Teach me this step' }).click();
  await page.getByLabel('Your response', { exact: true }).fill('A net force changes the velocity.');
  await page.getByRole('button', { name: 'Check my answer' }).click();
  await expect(page.getByRole('heading', { name: 'Your first response' })).toBeVisible();
  await page.getByText('Revise your explanation', { exact: true }).click();
  await page.getByLabel('Revised response').fill('The acceleration points along the net force.');
  await page.getByRole('button', { name: 'Save revision' }).click();
  await expect(page.getByText('The acceleration points along the net force.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Progress', exact: true }).click();
  await page.getByRole('button', { name: 'Evidence for Acceleration' }).click();
  const evidence = page.getByRole('region', { name: 'Supporting evidence' }).getByRole('article');
  await expect(evidence.getByText(/Assisted/)).toBeVisible();
  await expect(evidence.getByRole('blockquote')).toHaveText('A net force changes the velocity.');
  await expect(evidence.getByText('Revision · The acceleration points along the net force.')).toBeVisible();
});
test('a new course can be created without onboarding and the old workspaces stay outside navigation', async ({
  page,
}) => {
  await page.goto('/');
  const main = page.getByRole('main');
  await main.getByRole('button', { name: 'Create a course' }).click();
  await page.getByLabel('Course name').fill('Ecology');
  await page.getByRole('dialog').getByRole('button', { name: 'Create course', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Ecology' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start lesson' })).toBeEnabled();
  await expect(page.getByRole('button', { name: /Wikipedia|Coding|New Chat/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Lesson tutor' })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Offline Wikipedia|Usage|Web search/ })).toHaveCount(0);
});
