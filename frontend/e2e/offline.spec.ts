import { createGroup, createUser, deleteGroup, getGroupExpenses } from './support/api';
import { openAddExpense, saveEqualExpense } from './support/app';
import { expect, knownIssue, test } from './support/fixtures';

test.describe('Working offline', () => {
    test('an expense added offline is saved on reconnecting, even if the sign-in expired meanwhile', async ({ page, context, signIn, pageHealth, usable }) => {
        // Requests fail while offline, and the expired token is refused once.
        pageHealth.allowConsoleError(/ERR_INTERNET_DISCONNECTED|Failed to fetch|401/);
        const me = await createUser('Olga Offline');
        const carol = await createUser('Carol');
        const group = await createGroup(me, 'Cabin', { members: [carol] });
        await signIn(me, `/groups/${group.id}`);
        await expect(page.getByText('Nothing here yet.')).toBeVisible();

        const dialog = await openAddExpense(page);
        await expect(dialog.getByRole('button', { name: 'Carol', exact: true })).toBeVisible();
        await context.setOffline(true);
        await saveEqualExpense(dialog, { description: 'Firewood', amount: '30', with: ['Carol'] });
        await expect(page.getByText('Offline - 1 change pending')).toBeVisible();
        await usable();
        expect(await getGroupExpenses(me, group.id)).toEqual([]);

        // An access token lasts 30 minutes; this stands in for the wait.
        await page.evaluate(() => localStorage.setItem('token', 'expired'));
        await context.setOffline(false);

        await expect(page.getByText(/change pending|Syncing/)).toHaveCount(0);
        const saved = await getGroupExpenses(me, group.id);
        expect(saved.map(e => [e.description, e.amount])).toEqual([['Firewood', 3000]]);
    });

    test('a synced expense appears on the screen that is open @known-issue', async ({ page, context, signIn, pageHealth }) => {
        knownIssue('After reconnecting, an expense added offline is saved, but the open screen does not show it until you leave and come back.');
        pageHealth.allowConsoleError(/ERR_INTERNET_DISCONNECTED|Failed to fetch/);
        const me = await createUser('Olga Waiting');
        const carol = await createUser('Carol');
        const group = await createGroup(me, 'Cabin', { members: [carol] });
        await signIn(me, `/groups/${group.id}`);
        const dialog = await openAddExpense(page);
        await expect(dialog.getByRole('button', { name: 'Carol', exact: true })).toBeVisible();
        await context.setOffline(true);
        await saveEqualExpense(dialog, { description: 'Firewood', amount: '30', with: ['Carol'] });
        await context.setOffline(false);

        await expect(page.getByRole('button', { name: /Firewood/ })).toBeVisible();
    });

    test('a change the server refuses is reported, and can be discarded', async ({ page, context, signIn, pageHealth, usable }) => {
        pageHealth.allowConsoleError(/ERR_INTERNET_DISCONNECTED|Failed to fetch|40[034]/);
        const me = await createUser('Olga Refused');
        const carol = await createUser('Carol');
        const group = await createGroup(me, 'Doomed', { members: [carol] });
        await signIn(me, `/groups/${group.id}`);
        const dialog = await openAddExpense(page);
        await expect(dialog.getByRole('button', { name: 'Carol', exact: true })).toBeVisible();
        await context.setOffline(true);
        await saveEqualExpense(dialog, { description: 'Too late', amount: '30', with: ['Carol'] });

        // The group goes while they are away.
        await deleteGroup(me, group.id);
        await context.setOffline(false);

        await expect(page.getByText("1 change couldn't be saved")).toBeVisible();
        await usable();
        await page.getByRole('button', { name: 'Discard' }).click();
        const confirm = page.getByRole('alertdialog');
        await usable();
        await confirm.getByRole('button', { name: 'Discard' }).click();
        await expect(page.getByText("1 change couldn't be saved")).toBeHidden();
    });
});
