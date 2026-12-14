/**
 * The `test` every spec imports. On top of Playwright's own fixtures it adds:
 *
 * - `pageHealth` (automatic): fails the test if the page logged a console
 *   error, threw an uncaught exception, or got a 5xx from the API at any point
 *   — the silent failures a user sees as "the button did nothing".
 * - `signIn(user, path)`: lands a seeded user on a screen without typing a
 *   password (the login form has its own spec).
 * - `usable()`: the usability battery from usability.ts, on the current page.
 */
import { test as base, expect, type Page } from '@playwright/test';
import type { SeededUser } from './api';
import { API_URL } from './env';
import { expectUsableScreen } from './usability';

interface PageHealth {
    /** Tolerate console errors matching this pattern for the rest of the test. */
    allowConsoleError(pattern: RegExp): void;
}

interface Fixtures {
    pageHealth: PageHealth;
    signIn: (user: SeededUser, path?: string) => Promise<void>;
    usable: () => Promise<void>;
}

export async function signInPage(page: Page, user: SeededUser, path = '/') {
    // localStorage needs a document on the app's origin; /login is the
    // cheapest one, and it is where a signed-out visitor would be anyway.
    await page.goto('/login');
    await page.evaluate(([access, refresh]) => {
        localStorage.setItem('token', access);
        localStorage.setItem('refreshToken', refresh);
    }, [user.accessToken, user.refreshToken]);
    await page.goto(path);
}

export const test = base.extend<Fixtures>({
    pageHealth: [async ({ page }, use) => {
        const problems: string[] = [];
        const allowed: RegExp[] = [];

        page.on('console', msg => {
            if (msg.type() !== 'error') return;
            const text = msg.text();
            if (!allowed.some(re => re.test(text))) problems.push(`console.error: ${text}`);
        });
        page.on('pageerror', err => problems.push(`uncaught: ${err.message}`));
        page.on('response', res => {
            if (res.url().startsWith(API_URL) && res.status() >= 500) {
                problems.push(`API ${res.status()}: ${res.request().method()} ${res.url().slice(API_URL.length)}`);
            }
        });

        await use({ allowConsoleError: re => { allowed.push(re); } });

        expect(problems, 'The page reported errors during the test').toEqual([]);
    }, { auto: true }],

    signIn: async ({ page }, use) => {
        await use((user, path) => signInPage(page, user, path));
    },

    usable: async ({ page }, use, testInfo) => {
        await use(() => expectUsableScreen(page, testInfo));
    },
});

/**
 * Mark the current test as reproducing a usability bug that is not fixed yet.
 *
 * The test still runs and must still fail; CI stays green. The day the bug is
 * fixed the test passes, Playwright reports "expected to fail, but passed",
 * and whoever fixed it deletes this line — at which point the test guards the
 * fix. Keep `summary` to what the user experiences; the list of open ones is
 * `npx playwright test --grep @known-issue` (tag the test so it shows there).
 */
export function knownIssue(summary: string) {
    test.info().annotations.push({ type: 'known issue', description: summary });
    // E2E_KNOWN_ISSUES=show runs them as ordinary tests, so you can see exactly
    // where each one fails while working on the fix.
    if (process.env.E2E_KNOWN_ISSUES !== 'show') test.fail(true, summary);
}

export { expect };
