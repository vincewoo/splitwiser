import type { Page } from '@playwright/test';
import { addEqualExpense, createGroup, createUser } from './support/api';
import { isMobileLayout, openAddExpense, saveEqualExpense, showGroupSection } from './support/app';
import { API_URL } from './support/env';
import { expect, knownIssue, test } from './support/fixtures';

/**
 * Open an expense from the group feed in its editor. On a phone the row opens
 * the details dialog; on desktop it opens the side pane, whose Edit opens the
 * details dialog (see the known issue below), so both end at the same Edit.
 */
async function openExpenseEditor(page: Page, description: string) {
    await page.getByRole('button', { name: new RegExp(description) }).first().click();
    if (!isMobileLayout(page)) await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByRole('dialog', { name: 'Expense details' }).getByRole('button', { name: 'Edit', exact: true }).click();
    const editor = page.getByRole('dialog', { name: 'Edit expense' });
    await expect(editor).toBeVisible();
    return editor;
}

async function expectBalances(page: Page, balances: RegExp[]) {
    await showGroupSection(page, 'Balances');
    for (const line of balances) await expect(page.getByText(line).first()).toBeVisible();
}

test.describe('Expenses', () => {
    test('an expense added from the group page shows up in the feed and the balances at once', async ({ page, signIn, usable }) => {
        const me = await createUser('Ezra Payer');
        const carol = await createUser('Carol');
        const group = await createGroup(me, 'Ski Trip', { members: [carol], guests: ['Bob'] });
        await signIn(me, `/groups/${group.id}`);
        await expect(page.getByText('Nothing here yet.')).toBeVisible();

        const dialog = await openAddExpense(page);
        await usable();
        await saveEqualExpense(dialog, { description: 'Cabin', amount: '90', with: ['Carol', 'Bob'] });

        // No reload: the group page behind the dialog must pick the change up
        // (AppDataContext.refreshGeneration — see CLAUDE.md).
        await showGroupSection(page, 'Expenses');
        await expect(page.getByRole('button', { name: /Cabin.*\$90\.00/ })).toBeVisible();
        await expectBalances(page, [/\+\$60\.00/, /−\$30\.00/]);
        await usable();
    });

    test('editing the amount re-splits the expense and the balances follow', async ({ page, signIn }) => {
        const me = await createUser('Ezra Editor');
        const carol = await createUser('Carol');
        const group = await createGroup(me, 'Flat', { members: [carol] });
        await addEqualExpense(me, group.id, 'Groceries', 4000, [carol]);
        await signIn(me, `/groups/${group.id}`);
        await expectBalances(page, [/\+\$20\.00/]);

        await showGroupSection(page, 'Expenses');
        const editor = await openExpenseEditor(page, 'Groceries');
        await editor.getByRole('textbox', { name: 'Amount' }).fill('100');
        await editor.getByRole('button', { name: 'Save' }).click();
        await expect(editor).toBeHidden();
        // Close whatever details view is left over after saving.
        const details = page.getByRole('dialog', { name: 'Expense details' });
        if (await details.isVisible()) await details.getByRole('button', { name: 'Close' }).last().click();

        await expectBalances(page, [/\+\$50\.00/]);
    });

    test('deleting an expense asks first, then removes it and its balance', async ({ page, signIn }) => {
        const me = await createUser('Ezra Deleter');
        const carol = await createUser('Carol');
        const group = await createGroup(me, 'Flat', { members: [carol] });
        await addEqualExpense(me, group.id, 'Pizza', 3000, [carol]);
        await signIn(me, `/groups/${group.id}`);

        await page.getByRole('button', { name: /Pizza/ }).first().click();
        if (!isMobileLayout(page)) await page.getByRole('button', { name: 'Delete', exact: true }).click();
        const details = page.getByRole('dialog', { name: 'Expense details' });
        await details.getByRole('button', { name: 'Delete', exact: true }).click();
        await expect(details.getByText(/cannot be undone/)).toBeVisible();
        await details.getByRole('button', { name: 'Delete', exact: true }).click();
        await expect(details).toBeHidden();

        await showGroupSection(page, 'Expenses');
        await expect(page.getByRole('button', { name: /Pizza/ })).toHaveCount(0);
        await expect(page.getByText('Nothing here yet.')).toBeVisible();
    });

    test('an expense needs an amount', async ({ page, signIn }) => {
        const me = await createUser('Ezra Forgetful');
        const carol = await createUser('Carol');
        const group = await createGroup(me, 'Flat', { members: [carol] });
        await signIn(me, `/groups/${group.id}`);

        const dialog = await openAddExpense(page);
        await dialog.getByRole('textbox', { name: 'Description:' }).fill('Mystery');
        await dialog.getByRole('button', { name: 'Save' }).click();

        // Refused, saying why, with the form still there to fix…
        await expect(page.getByText('Enter an amount greater than zero.')).toBeVisible();
        await page.getByRole('button', { name: 'OK' }).click();
        await expect(dialog).toBeVisible();
        // …and nothing written behind the user's back.
        const res = await page.request.get(`${API_URL}/groups/${group.id}/expenses`, {
            headers: { authorization: `Bearer ${me.accessToken}` },
        });
        expect(await res.json()).toEqual([]);
    });

    test('Edit and Delete in the desktop expense pane do what they say @known-issue', async ({ page, signIn }) => {
        test.skip(isMobileLayout(page), 'The side pane is the desktop layout');
        knownIssue('Both buttons open the read-only details dialog; the user has to press Edit/Delete a second time');
        const me = await createUser('Ezra Desk');
        const carol = await createUser('Carol');
        const group = await createGroup(me, 'Flat', { members: [carol] });
        await addEqualExpense(me, group.id, 'Lamp', 2000, [carol]);
        await signIn(me, `/groups/${group.id}`);

        await page.getByRole('button', { name: /Lamp/ }).first().click();
        await page.getByRole('button', { name: 'Edit', exact: true }).click();
        await expect(page.getByRole('dialog', { name: 'Edit expense' })).toBeVisible({ timeout: 3000 });
    });
});
