/**
 * Keyboard conventions for every dialog: focus moves in when it opens, Tab
 * stays inside while it is open, Escape closes it, and closing hands focus
 * back to the page. Each is checked separately per dialog, so a regression is
 * pinned to the dialog and the behaviour.
 *
 * The behaviour itself lives in one place, src/hooks/useModalDialog.ts; a new
 * dialog should use it (or components/ui/Sheet) and get a row here.
 *
 * Desktop only (see testIgnore in playwright.config.ts): keyboard behaviours.
 */
import type { Locator, Page } from '@playwright/test';
import { addEqualExpense, createGroup, createUser } from './support/api';
import { openExpenseDetails } from './support/app';
import { expect, knownIssue, signInPage, test } from './support/fixtures';
import {
    expectEscapeCloses,
    expectFocusMovesInto,
    expectFocusReturns,
    expectFocusTrapped,
} from './support/usability';

type Behaviour = 'focus' | 'trap' | 'escape' | 'restore';

interface DialogCase {
    name: string;
    /** Open the dialog, starting signed in on the group page, and return it. */
    open: (page: Page) => Promise<Locator>;
    /** Behaviours this dialog is known to get wrong today, with what the user sees. */
    known?: Partial<Record<Behaviour, string>>;
}

const DIALOGS: DialogCase[] = [
    {
        name: 'New expense',
        open: async page => {
            await page.getByRole('button', { name: 'Add expense' }).first().click();
            return page.getByRole('dialog', { name: 'New expense' });
        },
    },
    {
        name: 'Create new group',
        open: async page => {
            await page.goto('/groups');
            await page.getByRole('button', { name: 'New group' }).click();
            return page.getByRole('dialog', { name: 'Create new group' });
        },
    },
    {
        name: 'Add guest',
        open: async page => {
            await page.getByRole('button', { name: 'Guest', exact: true }).click();
            return page.getByRole('dialog', { name: 'Add guest' });
        },
    },
    {
        name: 'Add member',
        open: async page => {
            await page.getByRole('button', { name: 'Add', exact: true }).click();
            return page.getByRole('dialog').last();
        },
    },
    {
        name: 'Expense details',
        open: page => openExpenseDetails(page, 'Cabin'),
    },
    {
        // The desktop expense pane's Edit opens this directly.
        name: 'Edit expense',
        open: async page => {
            await page.getByRole('button', { name: /Cabin/ }).first().click();
            await page.getByRole('button', { name: 'Edit', exact: true }).click();
            return page.getByRole('dialog', { name: 'Edit expense' });
        },
    },
    {
        name: 'Simplify debts',
        open: async page => {
            await page.getByRole('button', { name: 'Simplify debts' }).click();
            return page.getByRole('dialog').last();
        },
    },
    {
        name: 'Group settle up',
        open: async page => {
            await page.getByRole('button', { name: 'Settle up' }).first().click();
            return page.getByRole('dialog').last();
        },
    },
    {
        name: 'Group settings',
        open: async page => {
            await page.getByRole('button', { name: 'Group settings' }).click();
            return page.getByRole('dialog', { name: 'Group settings' });
        },
    },
    {
        name: 'Account sheet',
        open: async page => {
            await page.getByRole('button', { name: 'Your account' }).click();
            return page.getByRole('dialog').last();
        },
    },
];

const CHECKS: Record<Behaviour, { title: string; run: (page: Page, dialog: Locator) => Promise<void> }> = {
    focus: { title: 'moves focus into itself when it opens', run: expectFocusMovesInto },
    trap: { title: 'keeps Tab inside while open', run: expectFocusTrapped },
    escape: { title: 'closes on Escape', run: expectEscapeCloses },
    restore: { title: 'gives focus back to the page when it closes', run: expectFocusReturns },
};

test.describe('Dialogs follow keyboard conventions', () => {
    for (const dialog of DIALOGS) {
        for (const [behaviour, check] of Object.entries(CHECKS) as [Behaviour, typeof CHECKS[Behaviour]][]) {
            const known = dialog.known?.[behaviour];
            test(`${dialog.name} ${check.title}${known ? ' @known-issue' : ''}`, async ({ page }) => {
                if (known) knownIssue(known);
                const me = await createUser('Kai Keyboard');
                const carol = await createUser('Carol');
                const group = await createGroup(me, 'Ski Trip', { members: [carol] });
                await addEqualExpense(me, group.id, 'Cabin', 9000, [carol]);
                await signInPage(page, me, `/groups/${group.id}`);
                await page.getByRole('button', { name: /Cabin/ }).first().waitFor();

                const opened = await dialog.open(page);
                await check.run(page, opened);
            });
        }
    }

    test('Delete group, opened over Group settings, hands focus back to it', async ({ page }) => {
        const me = await createUser('Kai Keyboard');
        const group = await createGroup(me, 'Ski Trip');
        await signInPage(page, me, `/groups/${group.id}`);
        await page.getByRole('button', { name: 'Group settings' }).click();
        const settings = page.getByRole('dialog', { name: 'Group settings' });
        const opener = settings.getByRole('button', { name: 'Delete group' });
        await opener.click();
        const confirm = page.getByRole('alertdialog', { name: 'Delete group' });
        await expectFocusMovesInto(page, confirm);
        await expectFocusTrapped(page, confirm);

        // One Escape closes one dialog.
        await expectEscapeCloses(page, confirm);
        await expect(settings).toBeVisible();
        await expect(opener).toBeFocused();
    });
});
