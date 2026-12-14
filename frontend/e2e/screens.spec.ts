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
    makeGroupPublic,
    openTab,
    type SeededUser,
} from './support/api';
import { expect, knownIssue, test } from './support/fixtures';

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

    for (const [name, path] of publicScreens) {
        test(`${name} (signed out)`, async ({ page, usable }) => {
            const world = await livedInAccount();
            await page.goto(path(world));
            await settled(page);
            await expect(page.getByText(/something went wrong|not found|failed to load/i)).toHaveCount(0);
            await usable();
        });
    }

    test('expense details read as words, not codes @known-issue', async ({ page, signIn, usable }) => {
        const world = await livedInAccount();
        await signIn(world.me, `/groups/${world.groupId}`);
        await page.getByRole('button', { name: /Cabin/ }).first().click();
        const details = page.getByRole('dialog', { name: 'Expense details' });
        // On desktop the row opens a side pane; its Edit opens the dialog.
        if (!(await details.isVisible())) await page.getByRole('button', { name: 'Edit', exact: true }).click();
        await expect(details).toBeVisible();
        knownIssue('The details dialog shows "Split type EQUAL"; the desktop pane already says "Split equally"');
        await usable();
    });

    test('screens have a main heading and a main landmark @known-issue', async ({ page, signIn }) => {
        knownIssue('Signed-in screens have no <h1> and no <main>, so screen-reader users cannot jump to the content');
        const world = await livedInAccount();
        await signIn(world.me, '/');
        const missing: string[] = [];
        for (const [name, path] of signedInScreens) {
            await page.goto(path(world));
            await settled(page);
            if (await page.getByRole('heading', { level: 1 }).count() === 0) missing.push(`${name}: no h1`);
            if (await page.getByRole('main').count() === 0) missing.push(`${name}: no main landmark`);
        }
        expect(missing).toEqual([]);
    });
});
