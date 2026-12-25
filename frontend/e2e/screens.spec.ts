/**
 * Every screen, with real data on it, through the usability battery
 * (usability.ts): no sideways scrolling, clean copy, no new accessibility
 * violations, no console errors. Runs on desktop and on a phone.
 *
 * This is the broad net. A screen added to App.tsx should be added here too.
 */
import type { Page } from '@playwright/test';
import {
    addEqualExpense,
    befriend,
    createGroup,
    createUser,
    deleteExpense,
    makeGroupPublic,
    openTab,
    type SeededUser,
} from './support/api';
import { openExpenseDetails } from './support/app';
import { expect, test } from './support/fixtures';

interface World {
    me: SeededUser;
    carol: SeededUser;
    groupId: number;
    shareLinkId: string;
    tabId: number;
    tabToken: string;
}

/** An account that has been used for a while: a group, debts, a guest, a tab. */
async function livedInAccount(): Promise<World> {
    const me = await createUser('Jordan Lived-In');
    const carol = await createUser('Carol Friend');
    const group = await createGroup(me, 'Ski Trip', { members: [carol], guests: ['Bob'] });
    await addEqualExpense(me, group.id, 'Cabin', 9000, [carol]);
    await addEqualExpense(carol, group.id, 'Lift passes', 12000, [me]);
    await befriend(me, carol);
    await addEqualExpense(me, null, 'Taxi home', 2400, [carol]);
    for (const groupId of [group.id, null]) {
        const mistake = await addEqualExpense(me, groupId, 'Added twice', 1800, [carol]);
        await deleteExpense(me, mistake.id);
    }
    const shareLinkId = await makeGroupPublic(me, group.id);
    const tab = await openTab(me, 'Bar Sol', [
        { description: 'Negroni', price: 1400 },
        { description: 'Olives', price: 600 },
    ], { tax: 180 });
    return { me, carol, groupId: group.id, shareLinkId, tabId: tab.id, tabToken: tab.share_token };
}

const signedInScreens: [string, (w: World) => string][] = [
    ['Overview', () => '/'],
    ['Groups', () => '/groups'],
    ['A group', w => `/groups/${w.groupId}`],
    ['Group-less expenses', () => '/groups/groupless'],
    ['A group’s deleted expenses', w => `/groups/${w.groupId}/deleted`],
    ['Group-less deleted expenses', () => '/groups/groupless/deleted'],
    ['People', () => '/people'],
    ['A person', w => `/friends/${w.carol.id}`],
    ['Activity', () => '/activity'],
    ['Settle up', () => '/settle'],
    ['Tabs', () => '/tabs'],
    ['A tab board', w => `/tabs/${w.tabId}`],
    ['Account settings', () => '/account'],
    ['Help', () => '/help'],
];

const publicScreens: [string, (w: World) => string][] = [
    ['Sign in', () => '/login'],
    ['Register', () => '/register'],
    ['Forgot password', () => '/forgot-password'],
    ['A public group link', w => `/share/${w.shareLinkId}`],
    ['A tab claim link', w => `/t/${w.tabToken}`],
];

/** Wait for a screen to finish loading, so the checks see the real thing. */
async function settled(page: Page) {
    await page.waitForLoadState('networkidle');
    await expect(page.getByText(/^Loading\.*$/)).toHaveCount(0);
    await expect(page.locator('.animate-spin')).toHaveCount(0);
}

test.describe('Every screen is usable', () => {
    for (const [name, path] of signedInScreens) {
        test(`${name}`, async ({ page, signIn, usable }) => {
            const world = await livedInAccount();
            await signIn(world.me, path(world));
            await settled(page);
            await expect(page.getByText(/something went wrong|not found|failed to load/i)).toHaveCount(0);
            await usable();
        });
    }

    // The same screens in dark mode, which has its own palette to keep legible.
    // With no saved choice the app follows the system setting.
    for (const [name, path] of signedInScreens) {
        test(`${name} (dark)`, async ({ page, signIn, usable }) => {
            await page.emulateMedia({ colorScheme: 'dark' });
            const world = await livedInAccount();
            await signIn(world.me, path(world));
            await settled(page);
            await expect(page.locator('html')).toHaveClass(/\bdark\b/);
            await usable();
        });
    }

    for (const [name, path] of publicScreens) {
        test(`${name} (signed out)`, async ({ page, usable }) => {
            const world = await livedInAccount();
            await page.goto(path(world));
            await settled(page);
            await expect(page.getByText(/something went wrong|not found|failed to load/i)).toHaveCount(0);
            await usable();
        });
    }

    test('expense details read as words, not codes', async ({ page, signIn, usable }) => {
        const world = await livedInAccount();
        await signIn(world.me, '/');
        await openExpenseDetails(page, 'Cabin');
        await expect(page.getByRole('dialog', { name: 'Expense details' }).getByText('Equally')).toBeVisible();
        await usable();
    });

    /**
     * Exactly one <h1> and one <main> per screen, once it has rendered, so a
     * screen-reader user can jump straight to the content and hear what it is.
     */
    async function landmarksMissing(page: Page, screens: typeof signedInScreens, world: World) {
        const missing: string[] = [];
        for (const [name, path] of screens) {
            await page.goto(path(world));
            await settled(page);
            for (const [what, locator] of [
                ['h1', page.getByRole('heading', { level: 1 })],
                ['main landmark', page.getByRole('main')],
            ] as const) {
                try {
                    await expect(locator).toHaveCount(1, { timeout: 4000 });
                } catch {
                    missing.push(`${name}: ${await locator.count()} × ${what}`);
                }
            }
        }
        return missing;
    }

    test('signed-in screens have a main heading and a main landmark', async ({ page, signIn }) => {
        test.setTimeout(120_000);
        const world = await livedInAccount();
        await signIn(world.me, '/');
        expect(await landmarksMissing(page, signedInScreens, world)).toEqual([]);
    });

    test('signed-out screens have a main heading and a main landmark', async ({ page }) => {
        test.setTimeout(90_000);
        const world = await livedInAccount();
        expect(await landmarksMissing(page, publicScreens, world)).toEqual([]);
    });
});
