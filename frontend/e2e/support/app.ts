/**
 * The handful of steps that differ between the desktop and phone layouts,
 * written once so specs can say what the user does, not where the button is.
 */
import { expect, type Locator, type Page } from '@playwright/test';

export function isMobileLayout(page: Page): boolean {
    return (page.viewportSize()?.width ?? 1280) < 768;
}

/** Open the New expense dialog from wherever the user is. */
export async function openAddExpense(page: Page): Promise<Locator> {
    if (isMobileLayout(page)) {
        await page.getByRole('button', { name: 'New expense, tab or settlement' }).click();
        await page.getByRole('dialog', { name: 'Add something' }).getByText('Add an expense').click();
    } else {
        await page.getByRole('button', { name: 'Add expense' }).first().click();
    }
    const dialog = page.getByRole('dialog', { name: 'New expense' });
    await expect(dialog).toBeVisible();
    return dialog;
}

type GroupSection = 'Expenses' | 'Balances' | 'Spending' | 'People';

/**
 * On a phone the group page shows one section at a time behind a segmented
 * control; on desktop every section is on screen at once.
 */
export async function showGroupSection(page: Page, section: GroupSection) {
    if (!isMobileLayout(page)) return;
    await pickSegment(page.getByRole('radiogroup', { name: 'Group section' }), section);
}

/**
 * Choose an option of a SegmentedControl. Its radios are visually hidden
 * inside their labels, so tap the label, as a person does.
 */
export async function pickSegment(control: Locator, option: string) {
    await control.locator('label').filter({ has: control.page().getByRole('radio', { name: option, exact: true }) }).click();
    await expect(control.getByRole('radio', { name: option, exact: true })).toBeChecked();
}

/** Fill and save an equal split from the New expense dialog. */
export async function saveEqualExpense(
    dialog: Locator,
    opts: { description: string; amount: string; with: string[] },
) {
    await dialog.getByRole('textbox', { name: 'Amount' }).fill(opts.amount);
    await dialog.getByRole('textbox', { name: 'Description:' }).fill(opts.description);
    for (const name of opts.with) {
        const chip = dialog.getByRole('button', { name, exact: true });
        if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click();
        await expect(chip).toHaveAttribute('aria-pressed', 'true');
    }
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
}

/**
 * Open an expense's read-only details dialog. Activity's feed opens it on
 * every layout (a group page on desktop opens the side pane instead, whose
 * Edit and Delete go straight to those modes).
 */
export async function openExpenseDetails(page: Page, description: string): Promise<Locator> {
    await page.goto('/activity');
    await page.getByRole('button', { name: new RegExp(description) }).first().click();
    const details = page.getByRole('dialog', { name: 'Expense details' });
    await expect(details).toBeVisible();
    return details;
}
