import { readFile } from 'node:fs/promises';
import { addEqualExpense, createGroup, createUser } from './support/api';
import { showGroupSection } from './support/app';
import { expect, test } from './support/fixtures';

test.describe('Balance sheet export', () => {
    test('the CSV downloads from the Balances section on every layout', async ({ page, signIn, usable }) => {
        const owner = await createUser('Erin Export');
        const friend = await createUser('Frank Export');
        const group = await createGroup(owner, 'Cabin', { members: [friend] });
        await addEqualExpense(owner, group.id, 'Firewood', 5000, [friend]);
        await signIn(owner, `/groups/${group.id}`);
        await showGroupSection(page, 'Balances');

        const button = page.getByRole('button', { name: 'Export balance sheet (CSV)' });
        await expect(button).toBeVisible();
        await usable();

        const downloading = page.waitForEvent('download');
        await button.click();
        const download = await downloading;

        expect(download.suggestedFilename()).toMatch(/^balance-sheet-.+\.csv$/);
        expect(await readFile(await download.path(), 'utf8')).toContain('Firewood');
    });
});
