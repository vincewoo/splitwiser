import { addMonthlyRent, createGroup, createUser, getGroupExpenses } from './support/api';
import { openAddExpense, openExpenseDetails } from './support/app';
import { expect, test } from './support/fixtures';

test.describe('Repeating expenses', () => {
    test('rent set to repeat is added now and listed with its next date', async ({ page, signIn, usable }) => {
        const me = await createUser('Remy Renter');
        const carol = await createUser('Carol');
        const group = await createGroup(me, 'Flat', { members: [carol] });
        await signIn(me, `/groups/${group.id}`);

        const dialog = await openAddExpense(page);
        await dialog.getByRole('textbox', { name: 'Amount' }).fill('1500');
        await dialog.getByRole('textbox', { name: 'Description:' }).fill('Rent');
        await dialog.getByRole('button', { name: 'Carol', exact: true }).click();
        await dialog.getByLabel('Repeats:').selectOption('Every month');
        await expect(dialog.getByText(/^Added now and again on .*, then every month\.$/)).toBeVisible();
        await usable();
        await dialog.getByRole('button', { name: 'Save' }).click();
        await expect(dialog).toBeHidden();

        // The group picks up both the first one and the way to manage the rest.
        await expect(page.getByRole('button', { name: /Rent.*\$1,500\.00/ })).toBeVisible();
        await page.getByRole('link', { name: /Repeating expenses/ }).click();
        await expect(page.getByRole('button', { name: /Rent.*Every month · Flat.*Next on/ })).toBeVisible();
        await usable();
    });

    test('changing, pausing and stopping it leaves what was already added', async ({ page, signIn, usable }) => {
        const me = await createUser('Remy Changer');
        const carol = await createUser('Carol');
        const group = await createGroup(me, 'Flat', { members: [carol] });
        await addMonthlyRent(me, group.id, 150000, carol);
        await signIn(me, '/recurring');

        const row = page.getByRole('button', { name: /Rent/ });
        const sheet = page.getByRole('dialog', { name: 'Repeating expense' });

        await row.click();
        await usable();
        await sheet.getByLabel('Amount (USD)').fill('1600');
        await sheet.getByRole('button', { name: 'Save changes' }).click();
        await expect(sheet).toBeHidden();
        await expect(row).toContainText('$1,600.00');

        await row.click();
        await sheet.getByRole('button', { name: 'Pause' }).click();
        await expect(page.getByRole('heading', { name: 'Paused' })).toBeVisible();
        await row.click();
        await sheet.getByRole('button', { name: 'Resume' }).click();
        await expect(row).toContainText('Next on');

        await row.click();
        await sheet.getByRole('button', { name: 'Stop…' }).click();
        await sheet.getByRole('button', { name: 'Stop repeating' }).click();
        await expect(page.getByText(/Nothing repeats yet/)).toBeVisible();

        const expenses = await getGroupExpenses(me, group.id);
        expect(expenses.map(e => [e.description, e.amount])).toEqual([['Rent', 150000]]);
    });

    test('an expense it added leads back to it', async ({ page, signIn }) => {
        const me = await createUser('Remy Finder');
        const carol = await createUser('Carol');
        const group = await createGroup(me, 'Flat', { members: [carol] });
        await addMonthlyRent(me, group.id, 150000, carol);
        await signIn(me, '/');
        const details = await openExpenseDetails(page, 'Rent');
        await details.getByRole('button', { name: 'Manage repeating expenses' }).click();
        await expect(page.getByRole('heading', { name: 'Repeating expenses' })).toBeVisible();
    });
});
