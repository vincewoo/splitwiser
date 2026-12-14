/**
 * Usability checks shared by every spec.
 *
 * Each one encodes a class of problem users have actually reported, rather
 * than a pixel or a string: content wider than the phone, a control a screen
 * reader cannot name, a dialog the keyboard cannot leave, "1 items". They are
 * written to be called on whatever screen a journey has reached, so every new
 * journey gets them for free.
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page, type TestInfo } from '@playwright/test';

/**
 * Rules that already fail across the app, so they are tolerated (and reported
 * as an annotation on the test) instead of failing it. Anything *not* listed
 * here fails the build the first time it appears — same ratchet as the ESLint
 * warning ceiling in package.json. When one is fixed, delete its line.
 */
export const KNOWN_AXE_VIOLATIONS: Record<string, string> = {
    // The `--sw-dim` token (#75798c) is 3.4–4.1:1 on the light surfaces; AA
    // needs 4.5:1 for text this size. One token change fixes most instances.
    'color-contrast': 'text-sw-dim and accent-on-ghost text are below 4.5:1',
    // "Your account" / "Manage <name>" buttons show a name the label omits, so
    // voice-control users saying what they see ("click Alice") miss them.
    'label-content-name-mismatch': 'aria-label hides the visible name on account/member buttons',
    // Theme toggle and settings gear in the desktop rail are 20×20px.
    'target-size': 'desktop rail icon buttons are 20px, under the 24px minimum',
};

/**
 * Rules switched off outright, each a deliberate product decision rather than
 * an oversight. Moderate/minor rules are not gated at all (see expectAccessible).
 */
const DISABLED_AXE_RULES = [
    // index.html sets user-scalable=no on purpose, for an app-like feel.
    'meta-viewport',
];

/**
 * Axe (WCAG 2.2 A/AA + best practice) on the current page. Fails on any
 * critical or serious violation that is not in KNOWN_AXE_VIOLATIONS.
 */
export async function expectAccessible(page: Page, testInfo: TestInfo, scope?: string) {
    let builder = new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
        .disableRules(DISABLED_AXE_RULES);
    if (scope) builder = builder.include(scope);
    const { violations } = await builder.analyze();

    const blocking = violations.filter(
        v => (v.impact === 'critical' || v.impact === 'serious') && !(v.id in KNOWN_AXE_VIOLATIONS),
    );
    for (const v of violations) {
        if (v.id in KNOWN_AXE_VIOLATIONS) {
            testInfo.annotations.push({
                type: 'known a11y issue',
                description: `${v.id} ×${v.nodes.length}: ${KNOWN_AXE_VIOLATIONS[v.id]}`,
            });
        }
    }

    const report = blocking.map(v =>
        `${v.id} (${v.impact}): ${v.help}\n` +
        v.nodes.slice(0, 5).map(n => `    ${n.target.join(' ')}\n      ${n.failureSummary?.split('\n').join('\n      ')}`).join('\n'),
    ).join('\n\n');
    expect(blocking, `New accessibility violations on ${page.url()}:\n\n${report}`).toEqual([]);
}

/**
 * Nothing on the page is wider than the viewport. On a phone that means a
 * sideways-scrolling page, which is the single most common layout complaint.
 */
export async function expectNoHorizontalOverflow(page: Page) {
    const offenders = await page.evaluate(() => {
        const width = document.documentElement.clientWidth;
        if (document.documentElement.scrollWidth <= width + 1) return [];
        // Name the widest culprits so the failure says what to fix.
        return Array.from(document.querySelectorAll<HTMLElement>('body *'))
            .filter(el => {
                const r = el.getBoundingClientRect();
                return r.width > 0 && r.right > width + 1 && getComputedStyle(el).position !== 'fixed';
            })
            .slice(0, 5)
            .map(el => `<${el.tagName.toLowerCase()} class="${el.className}"> right edge ${Math.round(el.getBoundingClientRect().right)}px`);
    });
    expect(offenders, `Page scrolls sideways at ${page.viewportSize()?.width}px wide`).toEqual([]);
}

/**
 * Copy that reads as finished: count words agree with their numbers ("1 item",
 * never "1 items" or "split 1 ways"), and nothing internal leaks onto the
 * screen — a backend enum ("Split type EQUAL"), or a value that failed to
 * render ("$NaN", "undefined", "[object Object]"). Cheap to check, and exactly
 * the kind of slip that makes an app feel broken.
 */
export async function expectCleanCopy(page: Page) {
    const text = await page.locator('#root').innerText();
    const slips = [
        ...text.matchAll(/\b1 (items|people|persons|expenses|payments|lines|ways|members|guests|groups|days|claims|tabs)\b/g),
        ...text.matchAll(/\b(EQUAL|EXACT|PERCENTAGE|SHARES|ITEMIZED)\b/g),
        ...text.matchAll(/\bNaN\b|\bundefined\b|\bnull\b|\[object Object\]|Invalid Date/g),
    ].map(m => {
        const at = m.index ?? 0;
        return `"${m[0]}" in "…${text.slice(Math.max(0, at - 25), at + m[0].length + 25).replace(/\s+/g, ' ')}…"`;
    });
    expect(slips, `Copy problems on ${page.url()}`).toEqual([]);
}

/** The standard battery for "a screen the user has landed on". */
export async function expectUsableScreen(page: Page, testInfo: TestInfo) {
    await expectNoHorizontalOverflow(page);
    await expectCleanCopy(page);
    await expectAccessible(page, testInfo);
}

async function focusIsInside(page: Page, dialog: Locator): Promise<boolean> {
    const handle = await dialog.elementHandle();
    if (!handle) return false;
    return page.evaluate(el => el.contains(document.activeElement), handle);
}

/** Focus moved into the dialog when it opened, so keyboard users start there. */
export async function expectFocusMovesInto(page: Page, dialog: Locator) {
    await expect(dialog).toBeVisible();
    await expect.poll(() => focusIsInside(page, dialog), {
        message: 'Focus should move into a dialog when it opens',
    }).toBe(true);
}

/**
 * Tabbing round a modal dialog never lands on the page behind it. With
 * aria-modal="true" the page behind is announced as absent, so a focus ring
 * there is invisible to a screen-reader user and a keyboard user is lost.
 */
export async function expectFocusTrapped(page: Page, dialog: Locator, presses = 40) {
    const escapes: string[] = [];
    for (let i = 0; i < presses; i++) {
        await page.keyboard.press('Tab');
        if (!(await focusIsInside(page, dialog))) {
            escapes.push(await page.evaluate(() => {
                const el = document.activeElement as HTMLElement | null;
                return el ? `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.innerText ?? '').trim().slice(0, 40)}"` : 'body';
            }));
        }
    }
    expect(escapes, 'Tab moved focus out of the open dialog to').toEqual([]);
}

/** Escape dismisses the dialog — the one shortcut every dialog is expected to honour. */
export async function expectEscapeCloses(page: Page, dialog: Locator) {
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog, 'Escape should close the dialog').toBeHidden();
}

/**
 * Closing a dialog hands focus back to the page — normally the control that
 * opened it — rather than dropping it on <body>, which sends a keyboard user
 * back to the top of the document.
 */
export async function expectFocusReturns(page: Page, dialog: Locator) {
    await expect(dialog).toBeVisible();
    // Let the dialog finish opening (and take focus) before closing it.
    await expect
        .poll(() => dialog.evaluate(el => el.contains(document.activeElement)))
        .toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect
        .poll(
            () =>
                page.evaluate(() => {
                    const active = document.activeElement;
                    return !!active && active !== document.body && !active.closest('[aria-modal="true"]');
                }),
            { message: 'focus should return to the page, not be dropped on <body>' },
        )
        .toBe(true);
}
