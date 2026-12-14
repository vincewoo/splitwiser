/**
 * Keyboard conventions for every dialog: focus moves in when it opens, Tab
 * stays inside while it is open, Escape closes it. Each is checked separately
 * per dialog, so one that gets two of three right is tracked precisely.
 *
 * Desktop only (see testIgnore in playwright.config.ts): keyboard behaviours.
 */
import type { Locator, Page } from '@playwright/test';
import { addEqualExpense, createGroup, createUser } from './support/api';
import { openExpenseDetails } from './support/app';
import { knownIssue, signInPage, test } from './support/fixtures';
import { expectEscapeCloses, expectFocusMovesInto, expectFocusTrapped } from './support/usability';

type Behaviour = 'focus' | 'trap' | 'escape';

interface DialogCase {
    name: string;
    /** Open the dialog, starting signed in on the group page, and return it. */
    open: (page: Page) => Promise<Locator>;
    /** Behaviours this dialog is known to get wrong today, with what the user sees. */
    known?: Partial<Record<Behaviour, string>>;
}

// What each failure looks like to the person using it. All but Escape on the
// shared Sheet trace to the same cause: the hand-rolled dialogs set
// role="dialog" and aria-modal but none of the behaviour those promise. One
// shared hook (or moving them onto components/ui/Sheet) clears most of these.
const TRAP = 'Tab walks out of the dialog onto the page behind it';
const ESC = 'Escape does nothing; only the Close button or Cancel dismisses it';
const FOCUS = 'Focus stays on the button that opened it, behind the dialog';

const DIALOGS: DialogCase[] = [
    {
        name: 'New expense',
        open: async page => {
            await page.getByRole('button', { name: 'Add expense' }).first().click();
            return page.getByRole('dialog', { name: 'New expense' });
        },
        known: { focus: FOCUS, trap: TRAP, escape: ESC },
    },
    {
        name: 'Create new group',
        open: async page => {
            await page.goto('/groups');
            await page.getByRole('button', { name: 'New group' }).click();
            return page.getByRole('dialog', { name: 'Create new group' });
        },
        known: { trap: TRAP, escape: ESC },
    },
    {
        name: 'Add guest',
        open: async page => {
            await page.getByRole('button', { name: 'Guest', exact: true }).click();
            return page.getByRole('dialog', { name: 'Add guest' });
        },
        known: { trap: TRAP, escape: ESC },
    },
    {
        name: 'Add member',
        open: async page => {
            await page.getByRole('button', { name: 'Add', exact: true }).click();
            return page.getByRole('dialog').last();
        },
        known: { trap: TRAP, escape: ESC },
    },
    {
        name: 'Expense details',
        open: page => openExpenseDetails(page, 'Cabin'),
        known: { focus: FOCUS, trap: TRAP, escape: ESC },
    },
    {
        // The desktop expense pane's Edit opens this directly.
        name: 'Edit expense',
        open: async page => {
            await page.getByRole('button', { name: /Cabin/ }).first().click();
            await page.getByRole('button', { name: 'Edit', exact: true }).click();
            return page.getByRole('dialog', { name: 'Edit expense' });
        },
        known: { focus: FOCUS, trap: TRAP, escape: ESC },
    },
    {
        name: 'Simplify debts',
        open: async page => {
            await page.getByRole('button', { name: 'Simplify debts' }).click();
            return page.getByRole('dialog').last();
        },
        known: { focus: FOCUS, trap: TRAP, escape: ESC },
    },
    {
        name: 'Group settle up',
        open: async page => {
            await page.getByRole('button', { name: 'Settle up' }).first().click();
            return page.getByRole('dialog').last();
        },
        known: { focus: FOCUS, trap: TRAP, escape: ESC },
    },
    {
        name: 'Account sheet',
        open: async page => {
            await page.getByRole('button', { name: 'Your account' }).click();
            return page.getByRole('dialog').last();
        },
        known: { trap: TRAP },
    },
];

const CHECKS: Record<Behaviour, { title: string; run: (page: Page, dialog: Locator) => Promise<void> }> = {
    focus: { title: 'moves focus into itself when it opens', run: expectFocusMovesInto },
    trap: { title: 'keeps Tab inside while open', run: expectFocusTrapped },
    escape: { title: 'closes on Escape', run: expectEscapeCloses },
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
});
