/**
 * Tabs: one person scans the bill, everyone else claims their own lines from a
 * link on their own phone, with no account. Two browsers in every test, since
 * the whole point is that the host and the table are different people.
 */
import { devices, type Browser, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { createUser, getTab, openTab } from './support/api';
import { isMobileLayout } from './support/app';
import { expect, knownIssue, test } from './support/fixtures';

const RECEIPT = fileURLToPath(new URL('./fixtures/receipt.png', import.meta.url));

/** The bill backend/e2e_server.py's stub "reads" off any receipt. */
const DINER_ITEMS = [
    { description: 'Burger', price: 1500 },
    { description: 'Fries', price: 500 },
    { description: 'Salad', price: 1200 },
];

/** Somebody at the table, on their own phone, with no Splitwiser account. */
async function guestAtTheTable(browser: Browser, shareToken: string): Promise<Page> {
    const context = await browser.newContext({ ...devices['Pixel 7'] });
    const page = await context.newPage();
    await page.goto(`/t/${shareToken}`);
    return page;
}

test.describe('Tabs', () => {
    test('a host scans a receipt and opens a tab from the + menu', async ({ page, signIn, usable }) => {
        test.skip(!isMobileLayout(page), 'The + menu is the phone layout; desktop is the known issue below');
        const host = await createUser('Hana Host');
        await signIn(host, '/');

        await page.getByRole('button', { name: 'New expense, tab or settlement' }).click();
        await page.getByText('Split a bill at the table').click();
        const scanner = page.getByRole('dialog', { name: 'Scan a receipt' });
        const chooser = page.waitForEvent('filechooser');
        await scanner.getByRole('button', { name: 'Choose an image or PDF from your library' }).click();
        await (await chooser).setFiles(RECEIPT);
        await scanner.getByRole('button', { name: 'Read this receipt' }).click();

        // The review step: every line, and the printed total, before committing.
        await expect(scanner.getByText('Does this look right?')).toBeVisible();
        for (const item of DINER_ITEMS) {
            await expect(scanner.getByRole('button', { name: new RegExp(item.description) })).toBeVisible();
        }
        await expect(scanner.getByText('$35.20')).toBeVisible();
        await usable();
        await scanner.getByRole('button', { name: 'Next — who had what' }).click();

        const where = page.getByRole('dialog', { name: 'Open a tab' });
        const open = where.getByRole('button', { name: 'Open the tab' });
        await expect(open, 'Needs a venue name first').toBeDisabled();
        await where.getByRole('textbox', { name: 'Venue name' }).fill('E2E Diner');
        await where.getByRole('button', { name: '20%' }).click();
        await open.click();

        await expect(page).toHaveURL(/\/tabs\/\d+$/);
        await expect(page.getByText('E2E Diner').first()).toBeVisible();
        for (const item of DINER_ITEMS) {
            await expect(page.getByRole('button', { name: `Claim ${item.description}` })).toBeVisible();
        }
        await usable();
    });

    test('a guest claims their items from the link and the host sees it without reloading', async ({ browser, page, signIn, usable }) => {
        const host = await createUser('Hana Host');
        const tab = await openTab(host, 'E2E Diner', DINER_ITEMS, { tax: 320, tip: 640 });
        await signIn(host, `/tabs/${tab.id}`);
        await expect(page.getByText('E2E Diner').first()).toBeVisible();

        const guest = await guestAtTheTable(browser, tab.share_token);
        await expect(guest.getByRole('heading', { level: 1 })).toBeVisible();
        const start = guest.getByRole('button', { name: 'Start claiming' });
        await expect(start, 'Needs a name first').toBeDisabled();
        await guest.getByRole('textbox', { name: 'Your first name' }).fill('Maya');
        await start.click();

        const burger = guest.getByRole('button', { name: /^Burger/ });
        await burger.click();
        await expect(burger).toHaveAttribute('aria-pressed', 'true');
        await expect(burger).toContainText('All yours');
        await expectUsable(guest);

        // The host's board polls; Maya and her claim arrive on their own.
        await expect(page.getByText(/Maya/).first()).toBeVisible({ timeout: 15_000 });
        await expect(page.locator('#root')).toContainText(/\$15\.00\s*of \$32\.00\s*in items spoken for/, { timeout: 15_000 });
        await usable();

        const saved = await getTab(host, tab.id);
        expect(saved.items.find(i => i.description === 'Burger')?.claimed_by).toHaveLength(1);
        await guest.context().close();

        async function expectUsable(p: Page) {
            const { expectNoHorizontalOverflow, expectCleanCopy } = await import('./support/usability');
            await expectNoHorizontalOverflow(p);
            await expectCleanCopy(p);
        }
    });

    test('two people cannot claim under the same name', async ({ browser }) => {
        const host = await createUser('Hana Host');
        const tab = await openTab(host, 'Taqueria', DINER_ITEMS);

        const first = await guestAtTheTable(browser, tab.share_token);
        await first.getByRole('textbox', { name: 'Your first name' }).fill('Sam');
        await first.getByRole('button', { name: 'Start claiming' }).click();
        await expect(first.getByRole('heading', { name: 'What did you have?', exact: true })).toBeVisible();

        const second = await guestAtTheTable(browser, tab.share_token);
        // The refusal is a 4xx the browser logs; the page must still explain it.
        await second.getByRole('textbox', { name: 'Your first name' }).fill('sam');
        await second.getByRole('button', { name: 'Start claiming' }).click();
        await expect(second.getByText(/already claiming as that name/)).toBeVisible();
        await expect(second.getByRole('heading', { name: 'What did you have?', exact: true })).toHaveCount(0);

        await first.context().close();
        await second.context().close();
    });

    test('closing a tab spreads what nobody claimed and lands in balances', async ({ browser, page, signIn }) => {
        const host = await createUser('Hana Host');
        const tab = await openTab(host, 'E2E Diner', DINER_ITEMS);

        const guest = await guestAtTheTable(browser, tab.share_token);
        await guest.getByRole('textbox', { name: 'Your first name' }).fill('Maya');
        await guest.getByRole('button', { name: 'Start claiming' }).click();
        await guest.getByRole('button', { name: /^Burger/ }).click();
        await expect(guest.getByRole('button', { name: /^Burger/ })).toHaveAttribute('aria-pressed', 'true');

        await signIn(host, `/tabs/${tab.id}`);
        await page.getByRole('button', { name: 'Close the tab' }).click();
        await expect(page).toHaveURL(new RegExp(`/tabs/${tab.id}/close$`));
        // Fries + Salad, unclaimed, spread across the two of them.
        await expect(page.getByText(/2 things nobody claimed — \$17\.00/)).toBeVisible();
        await expect(page.locator('#root')).toContainText(/Spread across the 2 of you\s*\$8\.50\s*each/);
        // Maya had the $15 burger plus half of $17: $23.50, owed to the host.
        await expect(page.getByRole('button', { name: 'Maya Guest $23.50' })).toBeVisible();

        await page.getByRole('button', { name: 'Close it and tell everyone' }).click();
        await expect(page).not.toHaveURL(/\/close$/);

        const closed = await getTab(host, tab.id);
        expect(closed).toMatchObject({ status: 'closed' });
        // Whoever still has the link open learns it is over, not a dead page.
        await guest.reload();
        await expect(guest.getByText(/closed|settled|done/i).first()).toBeVisible();
        await guest.context().close();
    });

    test('a desktop user can start a tab @known-issue', async ({ page, signIn }) => {
        test.skip(isMobileLayout(page), 'Phones start tabs from the + menu (covered above)');
        knownIssue('Only the phone + menu opens the tab scanner; desktop has no way in, though /tabs says "Scan a bill and open a tab"');
        const host = await createUser('Hana Desk');
        await signIn(host, '/tabs');
        await expect(page.getByText(/No tabs yet/)).toBeVisible();
        await expect(
            page.getByRole('button', { name: /split a bill|open a tab|new tab|scan a bill/i }),
        ).toBeVisible({ timeout: 3000 });
    });

    test('every step of the receipt scanner has a way out @known-issue', async ({ page, signIn }) => {
        test.skip(!isMobileLayout(page), 'Reached from the phone + menu');
        knownIssue('"Does this look right?" has no Close or Cancel; the only way out is Retake, then Close');
        const host = await createUser('Hana Undecided');
        await signIn(host, '/');
        await page.getByRole('button', { name: 'New expense, tab or settlement' }).click();
        await page.getByText('Split a bill at the table').click();
        const scanner = page.getByRole('dialog', { name: 'Scan a receipt' });
        const chooser = page.waitForEvent('filechooser');
        await scanner.getByRole('button', { name: 'Choose an image or PDF from your library' }).click();
        await (await chooser).setFiles(RECEIPT);
        await scanner.getByRole('button', { name: 'Read this receipt' }).click();
        await expect(scanner.getByText('Does this look right?')).toBeVisible();

        await expect(scanner.getByRole('button', { name: /^(close|cancel)$/i })).toBeVisible({ timeout: 3000 });
    });
});
