import { createUser } from './support/api';
import { expect, test } from './support/fixtures';

test.describe('Signing up and in', () => {
    test('a new person can register and lands on a usable home screen', async ({ page, usable }) => {
        await page.goto('/register');
        await usable();

        await page.getByLabel('Full name').fill('Riley Newcomer');
        await page.getByLabel('Email address').fill(`riley.${Date.now()}@example.com`);
        await page.getByLabel('Password', { exact: true }).fill('correct-horse-9');
        await page.getByRole('button', { name: 'Register' }).click();

        await expect(page).toHaveURL('/');
        await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible();
        await expect(page.getByText(/add an expense to get started|tap \+ to add an expense/)).toBeVisible();
        await usable();
    });

    test('an existing user can sign in with email and password', async ({ page }) => {
        const user = await createUser('Sam Returning');
        await page.goto('/login');
        await page.getByLabel(/email/i).fill(user.email);
        await page.getByLabel('Password', { exact: true }).fill(user.password);
        await page.getByRole('button', { name: /sign in|log in/i }).click();

        await expect(page).toHaveURL('/');
        await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible();
    });

    test('a wrong password says so and keeps what was typed', async ({ page, pageHealth }) => {
        // The browser logs the 401 itself; that one is expected.
        pageHealth.allowConsoleError(/401/);
        const user = await createUser('Sam Typo');
        await page.goto('/login');
        await page.getByLabel(/email/i).fill(user.email);
        await page.getByLabel('Password', { exact: true }).fill('not-the-password');
        await page.getByRole('button', { name: /sign in|log in/i }).click();

        await expect(page.getByText('Invalid credentials')).toBeVisible();
        await expect(page).toHaveURL(/\/login$/);
        await expect(page.getByLabel(/email/i)).toHaveValue(user.email);
    });

    test('a signed-out visitor to a private page is sent to sign in', async ({ page }) => {
        await page.goto('/groups');
        await expect(page).toHaveURL(/\/login$/);
    });

    test('logging out ends the session for good', async ({ page, signIn }) => {
        const user = await createUser('Sam Leaving');
        await signIn(user, '/');

        await page.getByRole('button', { name: 'Your account' }).click();
        await page.getByRole('button', { name: 'Log out' }).click();
        await expect(page).toHaveURL(/\/login$/);

        // Back button / a bookmarked deep link must not reopen the app.
        await page.goto('/activity');
        await expect(page).toHaveURL(/\/login$/);
    });
});
