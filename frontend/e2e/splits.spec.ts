/**
 * Every split type, entered through the New expense form the way a person
 * does it, then checked to the cent: what was stored, what the balances say,
 * and what the details dialog reads back.
 *
 * The maths behind each type is unit-tested on both ends; what these cover is
 * the form in front of it — the per-person inputs, the mismatch confirm, the
 * item list — which is where usability bugs in a split tend to live.
 *
 * Every test splits $100 (or a bill) between the payer, a member (Carol) and
 * a guest (Bob), so a guest's share is exercised alongside an account's.
 */
import type { Locator, Page } from '@playwright/test';
import {
    addItemizedExpense,
    befriend,
    createGroup,
    createUser,
    getGroupBalances,
    getGroupExpenses,
    type SeededUser,
    type StoredExpense,
} from './support/api';
import { isMobileLayout, openAddExpense, openExpenseDetails, showGroupSection } from './support/app';
import { expect, test } from './support/fixtures';

type SplitChoice = 'Equal' | 'Exact' | 'Percent' | 'Shares' | 'By item';

interface Table {
    me: SeededUser;
    carol: SeededUser;
    groupId: number;
}

/** Mia pays; Carol has an account; Bob is a guest. Signed in on the group page. */
async function sitDown(_page: Page, signIn: (u: SeededUser, path?: string) => Promise<void>, name: string): Promise<Table> {
    const me = await createUser(name);
    const carol = await createUser('Carol');
    const group = await createGroup(me, 'Flat', { members: [carol], guests: ['Bob'] });
    await signIn(me, `/groups/${group.id}`);
    return { me, carol, groupId: group.id };
}

/** Open New expense with everyone in, and the split type chosen. */
async function startExpense(page: Page, opts: { description: string; amount?: string; split: SplitChoice }) {
    const dialog = await openAddExpense(page);
    if (opts.amount) await dialog.getByRole('textbox', { name: 'Amount' }).fill(opts.amount);
    await dialog.getByRole('textbox', { name: 'Description:' }).fill(opts.description);
    for (const name of ['Carol', 'Bob']) {
        const chip = dialog.getByRole('button', { name, exact: true });
        if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click();
        await expect(chip).toHaveAttribute('aria-pressed', 'true');
    }
    const pill = dialog.getByRole('radiogroup', { name: 'Split type' }).getByRole('radio', { name: opts.split });
    await pill.click();
    await expect(pill).toHaveAttribute('aria-checked', 'true');
    return dialog;
}

/** Type each person's figure into the Exact / Percent / Shares inputs. */
async function fillPerPerson(dialog: Locator, unit: 'USD' | '%' | 'shares', figures: Record<string, string>) {
    for (const [person, value] of Object.entries(figures)) {
        await dialog.getByRole('textbox', { name: `${person} ${unit}` }).fill(value);
    }
}

async function save(dialog: Locator) {
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
}

/** The newest expense's shares, by name, in cents. */
async function storedShares(table: Table): Promise<{ expense: StoredExpense; shares: Record<string, number> }> {
    const [expense] = await getGroupExpenses(table.me, table.groupId);
    const shares = Object.fromEntries(expense.splits.map(s => [s.user_name, s.amount_owed]));
    return { expense, shares };
}

/** The group page's balances list shows each person's figure. */
async function expectBalancesOnScreen(page: Page, table: Table, lines: [string, RegExp][]) {
    await page.goto(`/groups/${table.groupId}`);
    await showGroupSection(page, 'Balances');
    for (const [name, figure] of lines) {
        await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
        await expect(page.getByText(figure).first()).toBeVisible();
    }
}

test.describe('Split types', () => {
    test('Exact: each person owes what was typed for them', async ({ page, signIn, usable }) => {
        const table = await sitDown(page, signIn, 'Mia Exact');
        const dialog = await startExpense(page, { description: 'Dinner', amount: '100', split: 'Exact' });
        await fillPerPerson(dialog, 'USD', { You: '50', Carol: '30', Bob: '20' });
        await usable();
        await save(dialog);

        const { expense, shares } = await storedShares(table);
        expect(expense).toMatchObject({ amount: 10000, split_type: 'EXACT' });
        expect(shares).toEqual({ 'Mia Exact': 5000, Carol: 3000, Bob: 2000 });
        expect(await getGroupBalances(table.me, table.groupId)).toEqual({
            'Mia Exact': 5000, Carol: -3000, Bob: -2000,
        });
        await expectBalancesOnScreen(page, table, [['Carol', /−\$30\.00/], ['Bob', /−\$20\.00/]]);

        const details = await openExpenseDetails(page, 'Dinner');
        await expect(details.getByText('By exact amounts')).toBeVisible();
        await usable();
    });

    test('Exact: amounts that miss the total are caught before saving, and either fix works', async ({ page, signIn }) => {
        const table = await sitDown(page, signIn, 'Mia Mismatch');
        const dialog = await startExpense(page, { description: 'Groceries', amount: '100', split: 'Exact' });
        await fillPerPerson(dialog, 'USD', { You: '40', Carol: '20', Bob: '10' });
        await dialog.getByRole('button', { name: 'Save' }).click();

        // Says what is wrong in figures, and offers both ways out.
        const confirm = page.getByRole('alertdialog', { name: "Amounts don't match the total" });
        await expect(confirm).toContainText('add up to $70.00, but the total is $100.00');

        // Going back leaves everything as typed.
        await confirm.getByRole('button', { name: 'Go back' }).click();
        await expect(confirm).toBeHidden();
        await expect(dialog.getByRole('textbox', { name: 'You USD' })).toHaveValue('40');
        await expect(dialog.getByRole('textbox', { name: 'Amount' })).toHaveValue('100');

        // Taking the sum as the total saves it as $70.
        await dialog.getByRole('button', { name: 'Save' }).click();
        await confirm.getByRole('button', { name: 'Update total to $70.00' }).click();
        await expect(dialog).toBeHidden();

        const { expense, shares } = await storedShares(table);
        expect(expense.amount).toBe(7000);
        expect(shares).toEqual({ 'Mia Mismatch': 4000, Carol: 2000, Bob: 1000 });
    });

    test('Percent: each person owes their percentage of the total', async ({ page, signIn, usable }) => {
        const table = await sitDown(page, signIn, 'Mia Percent');
        const dialog = await startExpense(page, { description: 'Rent', amount: '100', split: 'Percent' });
        await fillPerPerson(dialog, '%', { You: '50', Carol: '30', Bob: '20' });
        await usable();
        await save(dialog);

        const { expense, shares } = await storedShares(table);
        // The form saves 'PERCENT' (the API docs say 'PERCENTAGE'; both are read).
        expect(expense.split_type).toBe('PERCENT');
        expect(shares).toEqual({ 'Mia Percent': 5000, Carol: 3000, Bob: 2000 });
        expect(await getGroupBalances(table.me, table.groupId)).toEqual({
            'Mia Percent': 5000, Carol: -3000, Bob: -2000,
        });

        // Both the feed and the details say it was by percentage; the feed
        // used to call a percent split "equal".
        await showGroupSection(page, 'Expenses');
        await expect(page.getByText(/percentages, 3 ways/)).toBeVisible();
        const details = await openExpenseDetails(page, 'Rent');
        await expect(details.getByText('By percentage')).toBeVisible();
    });

    test('Percent: percentages that do not make 100 are refused', async ({ page, signIn }) => {
        const table = await sitDown(page, signIn, 'Mia Ninety');
        const dialog = await startExpense(page, { description: 'Rent', amount: '100', split: 'Percent' });
        await fillPerPerson(dialog, '%', { You: '50', Carol: '30', Bob: '10' });
        await dialog.getByRole('button', { name: 'Save' }).click();

        // Whatever form the refusal takes, it names the problem and nothing is saved.
        await expect(page.getByText(/100\s*%|add up to 100|90\s*%/).first()).toBeVisible();
        expect(await getGroupExpenses(table.me, table.groupId)).toEqual([]);
    });

    test('Shares: the total is divided in proportion to each person\'s shares', async ({ page, signIn, usable }) => {
        const table = await sitDown(page, signIn, 'Mia Shares');
        const dialog = await startExpense(page, { description: 'Cabin', amount: '100', split: 'Shares' });
        await fillPerPerson(dialog, 'shares', { You: '2', Carol: '1', Bob: '1' });
        await usable();
        await save(dialog);

        const { expense, shares } = await storedShares(table);
        expect(expense.split_type).toBe('SHARES');
        expect(shares).toEqual({ 'Mia Shares': 5000, Carol: 2500, Bob: 2500 });
        expect(await getGroupBalances(table.me, table.groupId)).toEqual({
            'Mia Shares': 5000, Carol: -2500, Bob: -2500,
        });

        const details = await openExpenseDetails(page, 'Cabin');
        await expect(details.getByText('By shares')).toBeVisible();
    });

    test('Shares that do not divide evenly still add up to the cent', async ({ page, signIn }) => {
        const table = await sitDown(page, signIn, 'Mia Thirds');
        const dialog = await startExpense(page, { description: 'Taxi', amount: '100', split: 'Shares' });
        await fillPerPerson(dialog, 'shares', { You: '1', Carol: '1', Bob: '1' });
        await save(dialog);

        const { shares } = await storedShares(table);
        const values = Object.values(shares).sort();
        expect(values.reduce((a, b) => a + b, 0)).toBe(10000);
        expect(values).toEqual([3333, 3333, 3334]);
        const balances = await getGroupBalances(table.me, table.groupId);
        expect(Object.values(balances).reduce((a, b) => a + b, 0)).toBe(0);
    });

    test('By item: each line goes to whoever had it, and tax follows in proportion', async ({ page, signIn, usable }) => {
        const table = await sitDown(page, signIn, 'Mia Items');
        const dialog = await startExpense(page, { description: 'Trattoria', split: 'By item' });

        // Pasta is mine; the wine is Carol's and Bob's, shared.
        await addItem(page, dialog, 'Pasta', '18');
        await addItem(page, dialog, 'Wine', '30');
        await assign(dialog, 'Pasta', ['You']);
        await assign(dialog, 'Wine', ['Carol', 'Bob']);
        await dialog.getByRole('textbox', { name: 'Tax' }).fill('4.80');
        await expect(dialog.getByText(/Total\s*USD\s*52\.80/)).toBeVisible();
        await usable();
        await save(dialog);

        // Tax is 10% of the items, so each share carries 10% on top:
        // me 18 + 1.80; Carol and Bob 15 + 1.50 each.
        const { expense, shares } = await storedShares(table);
        expect(expense).toMatchObject({ amount: 5280, split_type: 'ITEMIZED' });
        expect(shares).toEqual({ 'Mia Items': 1980, Carol: 1650, Bob: 1650 });
        expect(await getGroupBalances(table.me, table.groupId)).toEqual({
            'Mia Items': 3300, Carol: -1650, Bob: -1650,
        });

        const details = await openExpenseDetails(page, 'Trattoria');
        await expect(details.getByText('By items')).toBeVisible();
        await expect(details.getByText('Pasta').first()).toBeVisible();
        await expect(details.getByText('Wine').first()).toBeVisible();
        await usable();
    });

    test('By item: a line nobody had is caught before saving, and going back keeps everything', async ({ page, signIn, usable }) => {
        const table = await sitDown(page, signIn, 'Mia Orphan');
        const dialog = await startExpense(page, { description: 'Bar', split: 'By item' });
        await addItem(page, dialog, 'Nachos', '12');
        await addItem(page, dialog, 'Beer', '8');
        await assign(dialog, 'Beer', ['Carol']);
        await dialog.getByRole('button', { name: 'Save' }).click();

        // Names the line, its price, and who would end up paying for it.
        const confirm = page.getByRole('alertdialog', { name: 'Nobody had Nachos' });
        await expect(confirm).toContainText("Nachos ($12.00) isn't assigned to anyone, so you would cover it.");
        await usable();
        expect(await getGroupExpenses(table.me, table.groupId)).toEqual([]);

        // Going back leaves the form as it was, ready to assign the line.
        await confirm.getByRole('button', { name: 'Go back' }).click();
        await expect(confirm).toBeHidden();
        await expect(itemCard(dialog, 'Beer').getByRole('button', { name: 'Carol', exact: true })).toHaveAttribute('aria-pressed', 'true');
        await assign(dialog, 'Nachos', ['Bob']);
        await save(dialog);

        const { shares } = await storedShares(table);
        expect(shares).toMatchObject({ Carol: 800, Bob: 1200 });
    });

    test('By item: a line nobody had can still be saved knowingly, on the payer, and stays flagged', async ({ page, signIn, usable }) => {
        const table = await sitDown(page, signIn, 'Mia Covers');
        const dialog = await startExpense(page, { description: 'Bar', split: 'By item' });
        await addItem(page, dialog, 'Nachos', '12');
        await addItem(page, dialog, 'Beer', '8');
        await assign(dialog, 'Beer', ['Carol']);
        await dialog.getByRole('button', { name: 'Save' }).click();
        await page.getByRole('alertdialog', { name: 'Nobody had Nachos' })
            .getByRole('button', { name: 'Save anyway' }).click();
        await expect(dialog).toBeHidden();

        // Carol owes her beer; the nachos stay with the payer, as the confirm said.
        expect(await getGroupBalances(table.me, table.groupId)).toMatchObject({
            'Mia Covers': 800, Carol: -800,
        });

        // Saved knowingly is not forgotten: the group's list flags the row...
        await page.goto(`/groups/${table.groupId}`);
        await showGroupSection(page, 'Expenses');
        const row = page.getByRole('button', { name: /Bar.*unassigned items/ }).first();
        await expect(row).toBeVisible();
        if (!isMobileLayout(page)) {
            // ...the desktop pane says so beside it...
            await row.click();
            await expect(page.getByText("Some items aren't assigned to anyone, so the payer covers them.")).toBeVisible();
            await usable();
        }

        // ...so do Activity and the person page for Carol, who was on it...
        await page.goto('/activity');
        await expect(page.getByRole('button', { name: /Bar.*unassigned items/ }).first()).toBeVisible();
        await befriend(table.me, table.carol);
        await page.goto(`/friends/${table.carol.id}`);
        await expect(page.getByRole('button', { name: /Bar.*unassigned items/ }).first()).toBeVisible();
        await usable();

        // ...and the details name the line and who is carrying it.
        const details = await openExpenseDetails(page, 'Bar');
        await expect(details.getByRole('alert')).toHaveText(
            "Nachos ($12.00) isn't assigned to anyone, so you cover it. Edit the expense to choose who had it.",
        );
        await usable();
    });

    test('an itemized expense with no group is flagged on the group-less list too', async ({ page, signIn, usable }) => {
        const me = await createUser('Mia Direct');
        const carol = await createUser('Carol');
        await befriend(me, carol);
        await addItemizedExpense(me, null, 'Food truck', [
            { description: 'Tacos', price: 900, had: [carol] },
            { description: 'Churros', price: 450, had: [] },
        ]);
        await addItemizedExpense(me, null, 'Bakery', [
            { description: 'Bread', price: 500, had: [me, carol] },
        ]);

        await signIn(me, '/groups/groupless');
        await expect(page.getByRole('button', { name: /Food truck.*unassigned items/ })).toBeVisible();
        // A complete one is left alone.
        await expect(page.getByRole('button', { name: /Bakery/ })).toBeVisible();
        await expect(page.getByRole('button', { name: /Bakery.*unassigned/ })).toHaveCount(0);
        await usable();

        await page.getByRole('button', { name: /Food truck/ }).click();
        const details = page.getByRole('dialog', { name: 'Expense details' });
        await expect(details.getByRole('alert')).toHaveText(
            "Churros ($4.50) isn't assigned to anyone, so you cover it. Edit the expense to choose who had it.",
        );
        await usable();
    });

    test('the editor asks too, before saving an itemized expense with a line nobody had', async ({ page, signIn }) => {
        const table = await sitDown(page, signIn, 'Mia Edits');
        const dialog = await startExpense(page, { description: 'Pub', split: 'By item' });
        await addItem(page, dialog, 'Pie', '14');
        await addItem(page, dialog, 'Cider', '6');
        await assign(dialog, 'Pie', ['You']);
        await assign(dialog, 'Cider', ['Carol']);
        await save(dialog);

        // Take Carol off the cider, leaving it on nobody.
        const details = await openExpenseDetails(page, 'Pub');
        await details.getByRole('button', { name: 'Edit', exact: true }).click();
        const editor = page.getByRole('dialog', { name: 'Edit expense' });
        const carol = itemCard(editor, 'Cider').getByRole('button', { name: 'Carol', exact: true });
        await carol.click();
        await expect(carol).toHaveAttribute('aria-pressed', 'false');
        await editor.getByRole('button', { name: 'Save' }).click();

        const confirm = page.getByRole('alertdialog', { name: 'Nobody had Cider' });
        await expect(confirm).toContainText("Cider ($6.00) isn't assigned to anyone");
        await confirm.getByRole('button', { name: 'Go back' }).click();
        await expect(editor).toBeVisible();
        const { shares } = await storedShares(table);
        expect(shares).toMatchObject({ Carol: 600 });
    });

    test('an Exact split opens in the editor as it was saved, and edits re-split it', async ({ page, signIn }) => {
        const table = await sitDown(page, signIn, 'Mia Reopen');
        const dialog = await startExpense(page, { description: 'Bills', amount: '100', split: 'Exact' });
        await fillPerPerson(dialog, 'USD', { You: '50', Carol: '30', Bob: '20' });
        await save(dialog);

        const details = await openExpenseDetails(page, 'Bills');
        await details.getByRole('button', { name: 'Edit', exact: true }).click();
        const editor = page.getByRole('dialog', { name: 'Edit expense' });
        await expect(editor.getByRole('radio', { name: 'Exact' })).toHaveAttribute('aria-checked', 'true');
        await expect(editor.getByRole('textbox', { name: 'Carol USD' })).toHaveValue('30');
        await expect(editor.getByRole('textbox', { name: 'Bob USD' })).toHaveValue('20');

        await editor.getByRole('textbox', { name: 'Carol USD' }).fill('40');
        await editor.getByRole('textbox', { name: 'Bob USD' }).fill('10');
        await editor.getByRole('button', { name: 'Save' }).click();
        await expect(page.getByRole('dialog')).toHaveCount(0);

        const { shares } = await storedShares(table);
        expect(shares).toEqual({ 'Mia Reopen': 5000, Carol: 4000, Bob: 1000 });
    });

    test('an itemized expense opens in the editor with its lines and who had them', async ({ page, signIn }) => {
        const table = await sitDown(page, signIn, 'Mia Relist');
        const dialog = await startExpense(page, { description: 'Diner', split: 'By item' });
        await addItem(page, dialog, 'Burger', '15');
        await addItem(page, dialog, 'Salad', '12');
        await assign(dialog, 'Burger', ['You']);
        await assign(dialog, 'Salad', ['Carol']);
        await save(dialog);
        const before = await storedShares(table);
        expect(before.shares).toMatchObject({ 'Mia Relist': 1500, Carol: 1200 });

        const details = await openExpenseDetails(page, 'Diner');
        await details.getByRole('button', { name: 'Edit', exact: true }).click();
        const editor = page.getByRole('dialog', { name: 'Edit expense' });
        await expect(editor.getByRole('radio', { name: 'By item' })).toHaveAttribute('aria-checked', 'true');
        await expect(itemCard(editor, 'Burger').getByRole('button', { name: 'You', exact: true })).toHaveAttribute('aria-pressed', 'true');
        await expect(itemCard(editor, 'Salad').getByRole('button', { name: 'Carol', exact: true })).toHaveAttribute('aria-pressed', 'true');

        // Saving untouched changes nothing.
        await editor.getByRole('button', { name: 'Save' }).click();
        await expect(page.getByRole('dialog')).toHaveCount(0);
        const after = await storedShares(table);
        expect(after.shares).toEqual(before.shares);
        expect(after.expense.amount).toBe(2700);
    });

    test('each split type keeps its own figures', async ({ page, signIn }) => {
        const table = await sitDown(page, signIn, 'Mia Switch');
        const dialog = await startExpense(page, { description: 'Dinner', amount: '100', split: 'Exact' });
        await fillPerPerson(dialog, 'USD', { You: '50', Carol: '30', Bob: '20' });
        await dialog.getByRole('radio', { name: 'Percent' }).click();

        // A dollar figure is not a percentage: Percent starts empty.
        for (const name of ['You', 'Carol', 'Bob']) {
            await expect(dialog.getByRole('textbox', { name: `${name} %` })).toHaveValue('');
        }
        await fillPerPerson(dialog, '%', { You: '60', Carol: '20', Bob: '20' });

        // Shares has its own blank slate too, and going back loses nothing.
        await dialog.getByRole('radio', { name: 'Shares' }).click();
        await expect(dialog.getByRole('textbox', { name: 'You shares' })).toHaveValue('');
        await dialog.getByRole('radio', { name: 'Exact' }).click();
        await expect(dialog.getByRole('textbox', { name: 'You USD' })).toHaveValue('50');
        await expect(dialog.getByRole('textbox', { name: 'Carol USD' })).toHaveValue('30');

        // Saving uses the type on screen, not the one typed last.
        await save(dialog);
        const { expense, shares } = await storedShares(table);
        expect(expense.split_type).toBe('EXACT');
        expect(shares).toEqual({ 'Mia Switch': 5000, Carol: 3000, Bob: 2000 });
    });

    test('Exact and Percent show how much is left to assign', async ({ page, signIn, usable }) => {
        await sitDown(page, signIn, 'Mia Running');
        const dialog = await startExpense(page, { description: 'Dinner', amount: '100', split: 'Exact' });
        await fillPerPerson(dialog, 'USD', { You: '50', Carol: '20' });
        await expect(dialog.getByText('$30.00 left of $100.00')).toBeVisible();
        await fillPerPerson(dialog, 'USD', { Bob: '40' });
        await expect(dialog.getByText('$10.00 over $100.00')).toBeVisible();
        await fillPerPerson(dialog, 'USD', { Bob: '30' });
        await expect(dialog.getByText('Adds up to $100.00')).toBeVisible();
        await usable();

        await dialog.getByRole('radio', { name: 'Percent' }).click();
        await expect(dialog.getByText('100% left')).toBeVisible();
        await fillPerPerson(dialog, '%', { You: '50', Carol: '20' });
        await expect(dialog.getByText('30% left')).toBeVisible();
        await fillPerPerson(dialog, '%', { Bob: '30' });
        await expect(dialog.getByText('Adds up to 100%')).toBeVisible();
    });
});

/** One item card in the By item list. */
function itemCard(dialog: Locator, description: string): Locator {
    // The list itself is a card too; the innermost match is the item's own.
    return dialog.locator('div.rounded-sw-card').filter({ hasText: description }).filter({
        has: dialog.page().getByRole('button', { name: 'Remove item' }),
    }).last();
}

async function addItem(page: Page, dialog: Locator, description: string, price: string) {
    await dialog.getByRole('button', { name: '+ Add' }).click();
    const modal = page.getByRole('dialog', { name: 'Add item' });
    await modal.getByRole('textbox', { name: 'Item description' }).fill(description);
    await modal.getByRole('spinbutton', { name: 'Price' }).fill(price);
    await modal.getByRole('button', { name: 'Add item' }).click();
    await expect(modal).toBeHidden();
    await expect(itemCard(dialog, description)).toBeVisible();
}

async function assign(dialog: Locator, description: string, people: string[]) {
    const card = itemCard(dialog, description);
    for (const person of people) {
        const chip = card.getByRole('button', { name: person, exact: true });
        await chip.click();
        await expect(chip).toHaveAttribute('aria-pressed', 'true');
    }
}
