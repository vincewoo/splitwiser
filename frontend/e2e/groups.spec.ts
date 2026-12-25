import { readFile } from 'node:fs/promises';
import { addEqualExpense, addExpenseWithGuest, createGroup, createUser, getShares } from './support/api';
import { isMobileLayout, showGroupSection } from './support/app';
import { expect, test } from './support/fixtures';

test.describe('Groups', () => {
    test('creating a group from the Groups page', async ({ page, signIn, usable }) => {
        const user = await createUser('Gail Organiser');
        await signIn(user, '/groups');
        await expect(page.getByText('No groups yet')).toBeVisible();
        await usable();

        await page.getByRole('button', { name: 'New group' }).click();
        const dialog = page.getByRole('dialog', { name: 'Create new group' });
        await dialog.getByRole('textbox', { name: 'Group name' }).fill('Lake House');
        await dialog.getByRole('combobox', { name: 'Default currency' }).selectOption('EUR');
        await dialog.getByRole('button', { name: 'Create group' }).click();
        await expect(dialog).toBeHidden();

        // The new group is listed straight away, without a reload…
        const row = page.getByRole('button', { name: /Lake House/ }).last();
        await expect(row).toBeVisible();
        await expect(page.getByText('No groups yet')).toBeHidden();

        // …and opens to its own page, in the currency that was picked.
        await row.click();
        await expect(page).toHaveURL(/\/groups\/\d+$/);
        await expect(page.getByText('Lake House').first()).toBeVisible();
        if (!isMobileLayout(page)) await expect(page.getByText(/settles in EUR/)).toBeVisible();
        await usable();
    });

    test('a group cannot be created without a name', async ({ page, signIn }) => {
        const user = await createUser('Gail Hasty');
        await signIn(user, '/groups');
        await page.getByRole('button', { name: 'New group' }).click();
        const dialog = page.getByRole('dialog', { name: 'Create new group' });

        // Either the button refuses or submitting explains — never a silent
        // no-op and never an unnamed group.
        const create = dialog.getByRole('button', { name: 'Create group' });
        if (await create.isEnabled()) {
            await create.click();
            await expect(dialog).toBeVisible();
            const name = dialog.getByRole('textbox', { name: 'Group name' });
            const explained = await name.evaluate((el: HTMLInputElement) => !el.validity.valid)
                || await dialog.getByText(/name/i).filter({ hasNotText: 'Group name' }).count() > 0;
            expect(explained, 'Submitting a nameless group should say why it was refused').toBe(true);
        }
        await dialog.getByRole('button', { name: 'Cancel' }).click();
        await expect(page.getByText('No groups yet')).toBeVisible();
    });

    test('adding a guest to a group', async ({ page, signIn, usable }) => {
        const owner = await createUser('Gail Host');
        const group = await createGroup(owner, 'Book Club');
        await signIn(owner, `/groups/${group.id}`);
        await showGroupSection(page, 'People');

        await page.getByRole('button', { name: 'Guest', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: 'Add guest' });
        await dialog.getByRole('textbox', { name: 'Guest name' }).fill('Morgan');
        await dialog.getByRole('button', { name: 'Add guest' }).click();
        await expect(dialog).toBeHidden();

        await expect(page.getByRole('button', { name: 'Manage Morgan' })).toBeVisible();
        if (!isMobileLayout(page)) await expect(page.getByText('People · 2')).toBeVisible();
        await usable();
    });

    test('a member added by email sees the group on their own Groups page', async ({ browser, page, signIn }) => {
        const owner = await createUser('Gail Owner');
        const friend = await createUser('Frankie Friend');
        const group = await createGroup(owner, 'Climbing');
        await signIn(owner, `/groups/${group.id}`);
        await showGroupSection(page, 'People');

        await page.getByRole('button', { name: 'Add', exact: true }).click();
        const dialog = page.getByRole('dialog').last();
        await dialog.getByRole('textbox').first().fill(friend.email);
        await dialog.getByRole('button', { name: /^add/i }).last().click();
        await expect(page.getByRole('button', { name: 'Manage Frankie Friend' })).toBeVisible();

        // The other person, in their own browser.
        const context = await browser.newContext();
        const theirPage = await context.newPage();
        await theirPage.goto('/login');
        await theirPage.evaluate(([a, r]) => {
            localStorage.setItem('token', a);
            localStorage.setItem('refreshToken', r);
        }, [friend.accessToken, friend.refreshToken]);
        await theirPage.goto('/groups');
        await expect(theirPage.getByRole('button', { name: /Climbing/ }).first()).toBeVisible();
        await context.close();
    });

    test('the owner merges a guest into the account that person joined with', async ({ page, signIn, usable }) => {
        const owner = await createUser('Gail Merger');
        const bob = await createUser('Bobby Tables');
        const group = await createGroup(owner, 'Road Trip', { members: [bob], guests: ['Bob'] });
        await addExpenseWithGuest(owner, group.id, 'Fuel', 6000, group.guestIds.Bob);
        await signIn(owner, `/groups/${group.id}`);
        await showGroupSection(page, 'People');

        await page.getByRole('button', { name: 'Manage Bob · guest' }).click();
        const sheet = page.getByRole('dialog');
        await sheet.getByLabel('Which account is Bob').selectOption({ label: 'Bobby Tables' });
        await sheet.getByRole('button', { name: 'Merge', exact: true }).click();
        await expect(sheet.getByText(/cannot be undone/)).toBeVisible();
        await usable();
        await sheet.getByRole('button', { name: 'Merge', exact: true }).click();

        await expect(page.getByRole('button', { name: 'Manage Bob · guest' })).toHaveCount(0);
        expect(await getShares(owner, group.id, 'Fuel')).toEqual({ 'Gail Merger': 3000, 'Bobby Tables': 3000 });
    });

    test('the owner renames a group from its settings', async ({ page, signIn, usable }) => {
        const owner = await createUser('Gail Renamer');
        const group = await createGroup(owner, 'Cabin');
        await signIn(owner, `/groups/${group.id}`);

        await page.getByRole('button', { name: 'Group settings' }).click();
        const dialog = page.getByRole('dialog', { name: 'Group settings' });
        await usable();
        await dialog.getByRole('textbox', { name: 'Group name' }).fill('Lake House');
        await dialog.getByRole('button', { name: 'Save' }).click();

        await expect(dialog).toBeHidden();
        await expect(page.getByRole('heading', { name: 'Lake House' })).toBeVisible();
    });

    test('the owner deletes a group, after being told it is not settled', async ({ page, signIn, usable }) => {
        const owner = await createUser('Gail Deleter');
        const friend = await createUser('Frankie Debtor');
        const group = await createGroup(owner, 'Old Flat', { members: [friend], guests: ['Morgan'] });
        await addEqualExpense(owner, group.id, 'Rent', 8000, [friend]);
        await signIn(owner, `/groups/${group.id}`);
        await expect(page.getByText('$40.00').first()).toBeVisible();

        await page.getByRole('button', { name: 'Group settings' }).click();
        await page.getByRole('button', { name: 'Delete group' }).click();
        const confirm = page.getByRole('alertdialog', { name: 'Delete group' });
        await expect(confirm.getByText(/isn't settled up/)).toBeVisible();
        await expect(confirm.getByText(/guests owe/)).toBeVisible();
        await usable();

        // Backing out leaves the group alone.
        await confirm.getByRole('button', { name: 'Cancel' }).click();
        await expect(confirm).toBeHidden();
        await page.getByRole('button', { name: 'Delete group' }).click();
        await confirm.getByRole('button', { name: 'Delete group' }).click();

        await expect(page).toHaveURL(/\/groups$/);
        await expect(page.getByText('No groups yet')).toBeVisible();

        // The expense outlives the group.
        await page.goto('/groups/groupless');
        await expect(page.getByRole('button', { name: /Rent/ })).toBeVisible();
    });

    test('a member who did not create the group is not offered its settings', async ({ page, signIn }) => {
        const owner = await createUser('Gail Creator');
        const member = await createUser('Frankie Member');
        const group = await createGroup(owner, 'Climbing', { members: [member] });
        await signIn(member, `/groups/${group.id}`);

        await expect(page.getByRole('button', { name: 'Share' })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Group settings' })).toHaveCount(0);
    });

    test('the balance sheet downloads as a CSV that reconciles', async ({ page, signIn, usable }) => {
        const owner = await createUser('Gail Sheet');
        const friend = await createUser('Frankie Sheet');
        const group = await createGroup(owner, 'Ledger', { members: [friend] });
        await addEqualExpense(owner, group.id, 'Tickets', 5000, [friend]);
        await signIn(owner, `/groups/${group.id}`);
        await showGroupSection(page, 'Balances');
        await expect(page.getByRole('button', { name: 'Export balance sheet (CSV)' })).toBeVisible();
        await usable();

        const downloading = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Export balance sheet (CSV)' }).click();
        const download = await downloading;

        expect(download.suggestedFilename()).toMatch(/^balance-sheet-.+\.csv$/);
        const csv = await readFile(await download.path(), 'utf8');
        expect(csv).toContain('Tickets');
        expect(csv).toContain('CHECKS');
        expect(csv).not.toMatch(/\bFAIL/);
    });
});
