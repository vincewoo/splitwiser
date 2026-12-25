# End-to-end tests

Playwright drives the real app (the FastAPI backend and the Vite frontend) the
way a person does, on a **desktop** (1280×800) and a **phone** (Pixel 7)
viewport. Unit tests prove the pieces work. This suite proves the journeys
work, and that the screens they pass through are usable.

## Running it

From `frontend/`, with the backend's venv set up as in CLAUDE.md:

```bash
npm run e2e                          # everything, both viewports
npm run e2e -- tabs.spec.ts          # one file
npm run e2e -- --project=mobile      # one viewport
npm run e2e -- -g "settle"           # by test name
npm run e2e:ui                       # Playwright's UI: watch, step, time-travel
npm run e2e:report                   # open the last HTML report
```

Playwright starts both servers itself and stops them afterwards:

- **Backend:** `backend/e2e_server.py` on port **8765**. This is the real app
  with a fresh SQLite file each run, rate limits off, and outbound calls
  stubbed. Exchange rates use the static fallback, and receipt scanning returns
  a fixed three-line bill (Burger $15, Fries $5, Salad $12, tax $3.20) whatever
  image is uploaded. Password reset links are kept in memory for the test to
  collect (`getResetPath`); no other email is sent.
- **Frontend:** the Vite dev server on port **5174**, pointed at 8765 by
  `VITE_API_PORT`.

The ports are deliberately not the dev defaults, so a run never touches the
servers you already have open. Override them with `E2E_API_PORT` and
`E2E_WEB_PORT`, and the interpreter with `E2E_PYTHON` (it defaults to
`backend/venv/bin/python`, then `python`). Outside CI, servers already
listening on those ports are reused, which makes repeated runs faster.

## What every test checks without being asked

- **Page health** (`fixtures.ts`, automatic). A console error, an uncaught
  exception, or a 5xx from the API at any point fails the test. Those are the
  "I tapped it and nothing happened" reports. A test that triggers an expected
  error (a wrong password, say) calls `pageHealth.allowConsoleError(/401/)`.
- **`usable()`** (`usability.ts`), called wherever a journey lands. It checks
  for:
  - **Sideways scrolling.** Nothing is wider than the viewport.
  - **Clean copy.** No "1 items" or "split 1 ways", no backend enum such as
    `EQUAL`, and no `NaN`, `undefined` or `[object Object]` on screen.
  - **Accessibility.** axe-core (WCAG 2.2 A/AA plus best practice) finds no
    critical or serious violation that isn't already in
    `KNOWN_AXE_VIOLATIONS` (currently empty). Every signed-in screen is also
    checked in dark mode, which has its own palette.

## Layout of the suite

| File | Covers |
|---|---|
| `auth.spec.ts` | Register, sign in, a wrong password, protected routes, reset a password, log out |
| `groups.spec.ts` | Create a group, add a guest, add a member who then sees it, merge a guest, export the CSV |
| `expenses.spec.ts` | Add, edit, delete; balances follow without a reload; percentage and itemized splits, money received |
| `recurring.spec.ts` | Set an expense to repeat, change it, pause it, stop it |
| `offline.spec.ts` | Add offline, reconnect with an expired sign-in, a change the server refuses |
| `share.spec.ts` | Claim a guest's seat by signing up, join with an account, a dead link |
| `settle.spec.ts` | Pay the suggested amount, pay part of it, see who owes you |
| `tabs.spec.ts` | Scan, open a tab, a guest claims on their own phone, close |
| `screens.spec.ts` | Every route, with lived-in data, through `usable()` |
| `dialogs.spec.ts` | Each dialog: focus moves in, Tab stays in, Escape closes, focus returns on close (desktop) |

`support/api.ts` seeds state through the API. A test builds what it needs
there, and clicks only through the journey it is about.

`support/app.ts` holds the few steps that differ between layouts (the phone's
+ menu and the group page's section tabs), so specs describe what the user
does rather than where the button is.

## Writing a test

- **Find things the way a person or a screen reader does:**
  `getByRole('button', { name: 'Save' })`, `getByLabel('Amount')`. If the only
  way to reach a control is a CSS class or a test id, that is usually a
  finding in its own right: it has no accessible name.
- **Prefer a journey to a page.** "An expense added from the group page shows
  up in the balances" catches more than "the balances render".
- **Run on both viewports** unless the feature only exists on one. In that
  case use `test.skip(isMobileLayout(page), 'why')`, or the reverse.
- **Call `usable()`** on each new screen or dialog the journey opens.
- **Add new routes** in `App.tsx` to `screens.spec.ts`.

## Known issues: tests for bugs that aren't fixed yet

A test that reproduces an open usability bug starts with

```ts
knownIssue('What the user experiences, in one sentence');
```

and carries `@known-issue` in its title. It runs on every build and must keep
failing, so CI stays green. When someone fixes the bug, the test starts
passing, Playwright reports **"expected to fail, but passed"**, and the fixer
deletes the `knownIssue` line. From then on the test guards the fix.

```bash
npm run e2e -- --grep @known-issue                          # the open list
E2E_KNOWN_ISSUES=show npm run e2e -- --grep @known-issue    # where each fails
```

Accessibility rules work the same way, at the level of an axe rule: one that
fails across the app and can't be fixed in the change that exposed it goes in
`KNOWN_AXE_VIOLATIONS` in `support/usability.ts`, with the reason. The list
is empty today, so any critical or serious violation fails the build. Delete a
line once its rule is fixed.

## When a test fails

The HTML report (`npm run e2e:report`, or the `playwright-report` artifact on
a CI run) has a screenshot and a full trace for every failure: each action,
the DOM before and after, the console, and the network. Open a trace locally
with `npx playwright show-trace <trace.zip>`.
