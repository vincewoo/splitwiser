import { createUser, getResetPath, getSignupPath } from './support/api';
import { expect, test } from './support/fixtures';

test.describe('Signing up and in', () => {
    test('a new person confirms their email and lands on a usable home screen', async ({ page, usable }) => {
        const email = `riley.${Date.now()}.${test.info().project.name}@example.com`;
        await page.goto('/register');
        await usable();

        await page.getByLabel('Full name').fill('Riley Newcomer');
        await page.getByLabel('Email address').fill(email);
        await page.getByLabel('Password', { exact: true }).fill('correct-horse-9');
        await page.getByRole('button', { name: 'Register' }).click();
        await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
        await usable();

        await page.goto(await getSignupPath(email));
        await usable();
        await page.getByRole('button', { name: 'Confirm and sign in' }).click();

        await expect(page).toHaveURL('/');
        await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible();
        await expect(page.getByText(/add an expense to get started|tap \+ to add an expense/)).toBeVisible();
        await usable();
    });

    test('somebody who confirms on another device carries on where they signed up', async ({ page, browser, pageHealth }) => {
        // The browser logs the 403 for signing in too early; that one is expected.
        pageHealth.allowConsoleError(/403/);
        const email = `quinn.${Date.now()}.${test.info().project.name}@example.com`;
        await page.goto('/register');
        await page.getByLabel('Full name').fill('Quinn Elsewhere');
        await page.getByLabel('Email address').fill(email);
        await page.getByLabel('Password', { exact: true }).fill('correct-horse-9');
        await page.getByRole('button', { name: 'Register' }).click();

        // Leaving and signing in instead leads back to the same place.
        await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
        await page.goto('/login');
        await page.getByLabel('Email address').fill(email);
        await page.getByLabel('Password', { exact: true }).fill('correct-horse-9');
        await page.getByRole('button', { name: 'Sign in', exact: true }).click();
        await page.getByRole('button', { name: "I've confirmed my email" }).click();
        await expect(page.getByText(/isn't confirmed yet/)).toBeVisible();
        await page.getByRole('button', { name: 'Send another link' }).click();
        await expect(page.getByText('We sent another link.')).toBeVisible();

        const phone = await browser.newPage();
        await phone.goto(new URL(await getSignupPath(email), page.url()).href);
        await phone.getByRole('button', { name: 'Confirm and sign in' }).click();
        await expect(phone.getByRole('navigation', { name: 'Primary' })).toBeVisible();
        await phone.close();

        await page.getByRole('button', { name: "I've confirmed my email" }).click();
        await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible();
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

    test('a forgotten password can be reset from the emailed link, once', async ({ page, pageHealth, usable }) => {
        const user = await createUser('Rita Reset');
        await page.goto('/login');
        await page.getByRole('link', { name: /forgot/i }).click();
        await page.getByLabel('Email address').fill(user.email);
        await page.getByRole('button', { name: 'Send reset link' }).click();
        await expect(page.getByRole('button', { name: 'Back to login' })).toBeVisible();
        await usable();

        const link = await getResetPath(user.email);
        const setPassword = async (password: string) => {
            await page.goto(link);
            await page.getByLabel('New password', { exact: true }).fill(password);
            await page.getByLabel('Confirm new password').fill(password);
            await page.getByRole('button', { name: 'Reset password' }).click();
        };
        await setPassword('a-new-password-1');
        await expect(page.getByText('Password reset successfully')).toBeVisible();

        await page.goto('/login');
        await page.getByLabel('Email address').fill(user.email);
        await page.getByLabel('Password', { exact: true }).fill('a-new-password-1');
        await page.getByRole('button', { name: 'Sign in', exact: true }).click();
        await expect(page).toHaveURL('/');

        // The link is spent: whoever finds that email later gets nowhere.
        pageHealth.allowConsoleError(/400/);
        await setPassword('somebody-elses-1');
        await expect(page.getByText(/already been used/)).toBeVisible();
    });
});
