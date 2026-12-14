import { addEqualExpense, createGroup, createUser } from './support/api';
import { showGroupSection } from './support/app';
import { expect, test } from './support/fixtures';

test.describe('Settling up', () => {
    test('paying the suggested amount clears the debt everywhere', async ({ page, signIn, usable }) => {
        const alice = await createUser('Alice Lender');
        const me = await createUser('Casey Debtor');
        const group = await createGroup(alice, 'Ski Trip', { members: [me] });
        await addEqualExpense(alice, group.id, 'Cabin', 9000, [me]);

        await signIn(me, '/settle');
        await expect(page.getByText(/1 payment and you're done/)).toBeVisible();
        await expect(page.getByText('You pay Alice Lender')).toBeVisible();
        await usable();

        await page.getByRole('button', { name: 'Mark as paid' }).click();
        await expect(page.getByText("You're all square")).toBeVisible();

        // The group agrees: the payment is in the feed and nobody owes anything.
        await page.goto(`/groups/${group.id}`);
        await expect(page.getByRole('button', { name: /Payment.*\$45\.00/ })).toBeVisible();
        await showGroupSection(page, 'Balances');
        await expect(page.getByText(/−\$45\.00/)).toHaveCount(0);
    });

    test('paying part of a debt leaves the rest owed', async ({ page, signIn }) => {
        const alice = await createUser('Alice Lender');
        const me = await createUser('Casey Partial');
        const group = await createGroup(alice, 'Flat', { members: [me] });
        await addEqualExpense(alice, group.id, 'Rent', 20000, [me]);

        await signIn(me, '/settle');
        await page.getByRole('button', { name: 'Different amount…' }).click();
        const sheet = page.getByRole('dialog').last();
        await sheet.getByRole('textbox').first().fill('40');
        await sheet.getByRole('button', { name: /record|mark|pay/i }).last().click();
        await expect(sheet).toBeHidden();

        await expect(page.getByText('$60.00').first()).toBeVisible();
        await expect(page.getByText("You're all square")).toHaveCount(0);
    });

    test('someone who is owed sees who owes them and how much', async ({ page, signIn, usable }) => {
        const me = await createUser('Alice Owed');
        const carol = await createUser('Carol Owing');
        const group = await createGroup(me, 'Dinner Club', { members: [carol] });
        await addEqualExpense(me, group.id, 'Dinner', 6000, [carol]);

        await signIn(me, '/');
        await expect(page.getByText('$30.00').first()).toBeVisible();
        await usable();

        await page.goto('/people');
        await expect(page.getByText(/Carol Owing/).first()).toBeVisible();
        await expect(page.getByText(/\$30\.00/).first()).toBeVisible();
        await usable();
    });
});
