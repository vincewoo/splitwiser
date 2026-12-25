import type { Page } from '@playwright/test';
import { addEqualExpense, createGroup, createUser, deleteExpense, getGroupExpenses, getShares } from './support/api';
import { isMobileLayout, openAddExpense, pickSegment, saveEqualExpense, showGroupSection } from './support/app';
import { API_URL } from './support/env';
import { expect, test } from './support/fixtures';

/**
 * Press Edit or Delete on an expense in the group feed. On a phone the row
 * opens the details dialog, which has the buttons; on desktop it opens the
 * side pane beside the list, which has them too. Either way it is one press.
 */
async function pressOnExpense(page: Page, description: string, button: 'Edit' | 'Delete') {
    await page.getByRole('button', { name: new RegExp(description) }).first().click();
    const holder = isMobileLayout(page) ? page.getByRole('dialog', { name: 'Expense details' }) : page;
    await holder.getByRole('button', { name: button, exact: true }).click();
}

async function openExpenseEditor(page: Page, description: string) {
    await pressOnExpense(page, description, 'Edit');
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
        // Saving puts the user back where they were, with nothing left open.
        await expect(page.getByRole('dialog')).toHaveCount(0);

        await expectBalances(page, [/\+\$50\.00/]);
    });

    test('deleting an expense asks first, then removes it and its balance', async ({ page, signIn }) => {
        const me = await createUser('Ezra Deleter');
        const carol = await createUser('Carol');
        const group = await createGroup(me, 'Flat', { members: [carol] });
        await addEqualExpense(me, group.id, 'Pizza', 3000, [carol]);
        await signIn(me, `/groups/${group.id}`);

        await pressOnExpense(page, 'Pizza', 'Delete');
        const details = page.getByRole('dialog', { name: 'Expense details' });
        await expect(details.getByText(/restore it later/)).toBeVisible();
        await details.getByRole('button', { name: 'Delete', exact: true }).click();
        await expect(details).toBeHidden();

        await showGroupSection(page, 'Expenses');
        await expect(page.getByRole('button', { name: /Pizza/ })).toHaveCount(0);
        await expect(page.getByText('Nothing here yet.')).toBeVisible();
    });

    test('an expense somebody else deleted says who, and can be restored', async ({ page, signIn, usable }) => {
        const me = await createUser('Ezra Restorer');
        const carol = await createUser('Carol');
        const group = await createGroup(me, 'Flat', { members: [carol] });
        const pizza = await addEqualExpense(me, group.id, 'Pizza', 3000, [carol]);
        await deleteExpense(carol, pizza.id);
        await signIn(me, `/groups/${group.id}`);
        await expect(page.getByText('Nothing here yet.')).toBeVisible();

        await page.getByRole('link', { name: 'Deleted expenses' }).click();
        await expect(page.getByText(/Deleted by Carol/)).toBeVisible();
        await page.getByRole('button', { name: 'History of Pizza' }).click();
        await expect(page.getByText('Carol deleted this')).toBeVisible();
        await expect(page.getByText('You added this')).toBeVisible();
        await usable();

        await page.getByRole('button', { name: 'Restore Pizza' }).click();
        await expect(page.getByText(/“Pizza” is back/)).toBeVisible();
        await expect(page.getByText('No deleted expenses')).toBeVisible();

        await page.getByRole('link', { name: 'Back to the group' }).click();
        await expect(page.getByRole('button', { name: /Pizza.*\$30\.00/ })).toBeVisible();
        await expectBalances(page, [/\+\$15\.00/]);
    });

    test('an open expense shows what an edit changed', async ({ page, signIn, usable }) => {
        const me = await createUser('Ezra Historian');
        const carol = await createUser('Carol');
        const group = await createGroup(me, 'Flat', { members: [carol] });
        await addEqualExpense(carol, group.id, 'Groceries', 4000, [me]);
        await signIn(me, `/groups/${group.id}`);

        const editor = await openExpenseEditor(page, 'Groceries');
        await editor.getByRole('textbox', { name: 'Amount' }).fill('100');
        await editor.getByRole('button', { name: 'Save' }).click();
        await expect(page.getByRole('dialog')).toHaveCount(0);

        // Desktop still has it open beside the list; a phone opens it again.
        if (isMobileLayout(page)) await page.getByRole('button', { name: /Groceries/ }).first().click();
        await expect(page.getByText('You changed this')).toBeVisible();
        await expect(page.getByText('Amount changed from $40.00 to $100.00')).toBeVisible();
        await expect(page.getByText('Your share changed from $20.00 to $50.00')).toBeVisible();
        await expect(page.getByText('Carol added this')).toBeVisible();
        await usable();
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

    test('Edit and Delete in the desktop expense pane each take one press', async ({ page, signIn }) => {
        test.skip(isMobileLayout(page), 'The side pane is the desktop layout');
        const me = await createUser('Ezra Desk');
        const carol = await createUser('Carol');
        const group = await createGroup(me, 'Flat', { members: [carol] });
        await addEqualExpense(me, group.id, 'Lamp', 2000, [carol]);
        await signIn(me, `/groups/${group.id}`);
        await page.getByRole('button', { name: /Lamp/ }).first().click();

        // Edit opens the form, filled in, not a second copy of the details.
        await page.getByRole('button', { name: 'Edit', exact: true }).click();
        const editor = page.getByRole('dialog', { name: 'Edit expense' });
        await expect(editor).toBeVisible();
        await expect(editor.getByRole('textbox', { name: 'Description' })).toHaveValue('Lamp');
        // Cancel goes back to the pane, which already shows the details.
        await editor.getByRole('button', { name: 'Cancel' }).click();
        await expect(page.getByRole('dialog')).toHaveCount(0);

        // Delete asks to delete straight away.
        await page.getByRole('button', { name: 'Delete', exact: true }).click();
        const confirm = page.getByRole('dialog', { name: 'Expense details' });
        await expect(confirm.getByText(/restore it later/)).toBeVisible();
        await confirm.getByRole('button', { name: 'Cancel' }).click();
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(page.getByRole('button', { name: /Lamp/ }).first()).toBeVisible();
    });

    test('a percentage split charges each person their part', async ({ page, signIn, usable }) => {
        const me = await createUser('Ezra Percent');
        const carol = await createUser('Carol');
        const group = await createGroup(me, 'Flat', { members: [carol] });
        await signIn(me, `/groups/${group.id}`);

        const dialog = await openAddExpense(page);
        await dialog.getByRole('textbox', { name: 'Amount' }).fill('200');
        await dialog.getByRole('textbox', { name: 'Description:' }).fill('Rent');
        await dialog.getByRole('button', { name: 'Carol', exact: true }).click();
        await dialog.getByRole('radio', { name: 'Percent' }).click();
        await dialog.getByRole('textbox', { name: 'You %' }).fill('25');
        await dialog.getByRole('textbox', { name: 'Carol %' }).fill('75');
        await usable();
        await dialog.getByRole('button', { name: 'Save' }).click();
        await expect(dialog).toBeHidden();

        await expectBalances(page, [/\+\$150\.00/, /−\$150\.00/]);
        expect(await getShares(me, group.id, 'Rent')).toEqual({ 'Ezra Percent': 5000, Carol: 15000 });
    });

    test('an itemized bill charges each person for their items and their part of the tax', async ({ page, signIn, usable }) => {
        const me = await createUser('Ezra Items');
        const carol = await createUser('Carol');
        const group = await createGroup(me, 'Dinner Club', { members: [carol] });
        await signIn(me, `/groups/${group.id}`);

        const dialog = await openAddExpense(page);
        await dialog.getByRole('textbox', { name: 'Description:' }).fill('Bistro');
        await dialog.getByRole('button', { name: 'Carol', exact: true }).click();
        await dialog.getByRole('radio', { name: 'By item' }).click();
        for (const [item, price] of [['Soup', '10'], ['Steak', '30']]) {
            await dialog.getByRole('button', { name: '+ Add' }).click();
            const adder = page.getByRole('dialog', { name: 'Add item' });
            await adder.getByLabel('Item description').fill(item);
            await adder.getByLabel('Price').fill(price);
            await adder.getByRole('button', { name: 'Add item' }).click();
            await expect(adder).toBeHidden();
        }
        // Each item has its own row of people, below the row for the whole bill.
        await dialog.getByRole('button', { name: 'You', exact: true }).nth(1).click();
        await dialog.getByRole('button', { name: 'Carol', exact: true }).nth(2).click();
        await dialog.getByRole('textbox', { name: 'Tax' }).fill('4');
        await usable();
        await dialog.getByRole('button', { name: 'Save' }).click();
        await expect(dialog).toBeHidden();

        // $10 and $30, plus a quarter and three quarters of the $4 tax.
        expect(await getShares(me, group.id, 'Bistro')).toEqual({ 'Ezra Items': 1100, Carol: 3300 });
        await expectBalances(page, [/\+\$33\.00/, /−\$33\.00/]);
    });

    test('money received is owed to the others, not by them', async ({ page, signIn, usable }) => {
        const me = await createUser('Ezra Income');
        const carol = await createUser('Carol');
        const group = await createGroup(me, 'Flat', { members: [carol] });
        await signIn(me, `/groups/${group.id}`);

        await openAddExpense(page);
        await pickSegment(page.getByRole('radiogroup', { name: 'Entry type' }), 'Money received');
        const dialog = page.getByRole('dialog', { name: 'Money received' });
        await usable();
        await saveEqualExpense(dialog, { description: 'Deposit back', amount: '100', with: ['Carol'] });

        const [saved] = await getGroupExpenses(me, group.id);
        expect(saved.kind).toBe('income');
        // I hold the whole $100, so I owe Carol her half.
        await showGroupSection(page, 'Balances');
        await expect(page.getByText(/−\$50\.00/).first()).toBeVisible();
        const balances = await page.request.get(`${API_URL}/groups/${group.id}/balances`, {
            headers: { authorization: `Bearer ${me.accessToken}` },
        });
        const mine = (await balances.json()).find((b: { user_id: number }) => b.user_id === me.id);
        expect(mine.amount).toBe(-5000);
    });
});
