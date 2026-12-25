# Feature Details

## Group Default Currency

Groups can have a default currency that streamlines expense creation and balance viewing.

**Database Schema:**
- `groups.default_currency` (String, default: "USD") - The preferred currency for the group

**Supported Currencies:**
- USD (US Dollar)
- EUR (Euro)
- GBP (British Pound)
- JPY (Japanese Yen)
- CAD (Canadian Dollar)
- CNY (Chinese Yuan)
- HKD (Hong Kong Dollar)

**Validation:**
- Pydantic field validator in `schemas.py` ensures only valid currencies are accepted
- Invalid currencies return 422 Unprocessable Entity error

**Frontend Features:**
1. **Group Creation** - Currency selector dropdown in sidebar (defaults to USD)
2. **Group Editing** - Default currency can be changed via Edit Group modal
3. **Expense Pre-fill** - When creating an expense in a group, currency automatically pre-fills with group's default
4. **Balance Display** - Toggle button to view all balances converted to group's default currency

**Backend Implementation:**
- `POST /groups` - Accepts `default_currency` in request body
- `PUT /groups/{group_id}` - Updates `default_currency` field
- `GET /groups/{group_id}` - Returns group with `default_currency` field

## Historical Exchange Rate Caching

Expenses cache their exchange rate at creation time for accurate historical tracking.

**Problem Solved:**
Exchange rates fluctuate daily. Without caching historical rates, old expenses would be converted using today's rates, leading to inaccurate balance calculations.

**Solution:**
Cache the exchange rate from the expense's currency to USD on the date of the expense.

**Database Schema:**
- `expenses.exchange_rate` (String, nullable) - Exchange rate from expense currency to USD on expense date
- Stored as string for SQLite compatibility
- Example: "1.0945" (means 1 EUR = 1.0945 USD on that date)

**API Used: Frankfurter API**
- URL: `https://api.frankfurter.app/`
- Free, no API key required
- Historical rates back to 1999
- Maintained using European Central Bank data
- No rate limits for reasonable usage

**How It Works:**

1. **On Expense Creation:**
   ```python
   # User creates expense with date "2024-01-15" and currency "EUR"
   exchange_rate = get_exchange_rate_for_expense("2024-01-15", "EUR")
   # Fetches from: https://api.frankfurter.app/2024-01-15?from=EUR&to=USD
   # Returns: 1.0945
   # Stores in expense.exchange_rate = "1.0945"
   ```

2. **On Balance Viewing:**
   - Frontend fetches current rates from `/exchange_rates` endpoint
   - Backend calls Frankfurter API for latest rates
   - Frontend uses current rates for balance conversion display

**Fallback Mechanism:**
If Frankfurter API is unavailable:
- Falls back to hardcoded rates in `EXCHANGE_RATES` dict
- Prints warning to console
- System continues to function normally

**Functions:**
- `fetch_historical_exchange_rate(date, from_currency, to_currency)` - Fetches historical rate from API
- `get_exchange_rate_for_expense(date, currency)` - Wrapper with fallback logic
- `get_exchange_rates()` - Fetches current rates for frontend

## Balance Grouping by Currency

Group balance display intelligently groups and converts between currencies.

**Two Display Modes:**

1. **Grouped by Currency (Default):**
   - Balances organized by currency with section headers
   - Example:
     ```
     USD
       Alice  +$50.00
       Bob    -$30.00

     EUR
       Alice  +€20.00
     ```

2. **Converted to Group Currency (Toggle):**
   - All balances converted to group's default currency
   - Aggregates multi-currency balances per person
   - Example (group default: USD):
     ```
     Alice  +$73.30  (combined $50 + €20)
     Bob    -$30.00
     ```

**Frontend Implementation:**
- Toggle button: "Show in {currency}" / "Show by currency"
- Uses current exchange rates from `/exchange_rates` endpoint
- Client-side conversion for fast, responsive UI
- Filters out near-zero balances after conversion

**Conversion Logic:**
```typescript
// Convert through USD as intermediary
const amountInUSD = amount / exchangeRates[fromCurrency];
const converted = amountInUSD * exchangeRates[toCurrency];
```

## Currency Conversion Flow

```
Expense Created (2024-01-15)
    ↓
Fetch historical rate for 2024-01-15
    ↓ (Frankfurter API)
Cache rate in expense.exchange_rate
    ↓
Store expense with cached rate
    ↓
View Balances Today
    ↓
Fetch current rates
    ↓ (Frankfurter API)
Display with today's conversion rates
```

## Simplified Debts That Stay Put

The Simplify Debts screen answers "who pays whom", and people act on that
answer offline — it gets read out at the table, pasted into a group chat, and
then paid over the next few days. So the plan has to survive being carried
out: recording one of its payments must not change anybody else's.

That is not free. The plan comes from a greedy matching — biggest debtor
against biggest creditor, repeatedly — and recording a payment changes the
balances it sorts by. Ana paying her $12.00 could turn "Ben pays Eve $8.00,
Ben pays Fay $7.00" into "Ben pays Eve $11.00, Ben pays Fay $4.00": the same
total, correct either way, and completely wrong to a group that has already
agreed who is sending what.

The fix separates the two things the balances were doing at once:

- **Amounts** come from the live ledger, so the plan is never stale.
- **Order** comes from an *anchor* ledger — the same group with settle-up
  payments left out. Recording a payment cannot move it.

`utils/balances.py::plan_group_settlement` computes both from one read of the
expenses and hands them to `simplify`. With the order fixed, the matching is
just two lists laid along a line, paying across wherever they overlap — and
settling a transaction shrinks both of its endpoints by the same amount at the
same point on that line, so every other overlap keeps its length. Paying part
of one is equally safe: that transaction shrinks and nothing else moves.

What legitimately does re-plan: a new expense, an edited one, or a payment to
somebody the plan never named. Those change the underlying problem, and the
group needs the new answer.

Two supporting details make the guarantee hold in practice:

- Plan amounts are whole cents. They are quoted to people and recorded as an
  expense in whole cents, so a fraction of one would come back as dust that
  never cancels.
- An expense already denominated in the group's currency is not converted at
  all (`convert_split_to_currency`). The round trip through USD uses the rate
  stored on the expense going out and the static table coming back, so it is
  not the identity — a €100.00 payment recorded against a €100.00 debt used to
  clear slightly more or less than the debt itself, and leave a stub behind.

## Settling for a Different Amount

The plan says "Sam pays you $54.35". What arrives is often $50 (they rounded),
$40 (they paid part of it) or $60 (they rounded the other way). The ledger should
hold what happened, not what was suggested — so every surface that records a
plan payment can record it for a different figure.

There is no settlement endpoint to change. A settlement is an ordinary
`POST /expenses` with `kind: "settlement"` (the legacy `is_settlement: true`
still works as a compat alias), the debtor as payer and the creditor carrying
the whole amount, and the backend has never cared whether that amount matches
anything. The plan-stability guarantee above is what makes
a partial payment *safe* rather than merely possible: it shrinks its own
transaction and moves nothing else
(`test_partial_payment_end_to_end_shrinks_only_its_own_transaction`).

### The sheet

`frontend/src/components/SettleAmountSheet.tsx`, opened by **Different
amount…** under a row's *Mark as paid* on both `routes/SettleUpPage.tsx` and
`SimplifyDebtsModal.tsx`. *Mark as paid* itself stays a single tap for the
suggested figure, since that is still the common case.

- The field starts from the suggested figure, so the usual correction is a
  couple of digits. Typing goes through `sanitizeAmountInput`, the same rules
  as the add-expense field.
- The currency is a fixed label. A debt is quoted in the group's currency
  because that is the only currency a payment cancels it in exactly (see the
  `convert_split_to_currency` note above); offering a picker here would invite
  a stub.
- The line under the field says what the figure would leave behind — *Leaves
  $14.35 outstanding* or *Clears what you owe Sam* — with the wording in
  `utils/settleAmount.ts` so the direction is unit-tested. Getting "Sam will
  then owe you" backwards would be worse than saying nothing.
- The Venmo hand-off inside the sheet follows the typed figure, so "pay $40
  with Venmo" and "record $40" agree.

### Overpaying is allowed

Somebody who rounded $54.35 up to $60 really did send $60. Refusing it would
leave the ledger wrong by $5.65 and the person with nothing honest to record,
so the sheet lets it through — with a firmer notice than a partial gets,
because the payer comes out owed money and the group will see that.

The notice is careful about what that means. Balances are per person, not
per pair: the excess raises the payer's balance by $5.65 and lowers the
payee's by the same, and whom the plan then has pay it depends on the rest of
the group — if the payer also owed somebody else, it nets against that first.
So the copy says "you'll be owed $5.65 instead", not "Sam will owe you $5.65",
which would be wrong exactly when the netting kicks in
(`test_overpayment_end_to_end_moves_the_excess_to_the_payer`).

### What gets recorded

The same expense as a full payment, at the typed amount, with the note
extended so the feed row explains why the balance did not go to zero — each
surface keeps its own prefix: `Recorded from Settle up · $40.00 against $54.35
suggested` from `/settle`, `Created by Simplify Debts · …` from the modal.

On `SettleUpPage` a partially paid row stays on screen and comes back smaller
when the plan reloads; a full payment or an overpayment takes it off, since
either way that pair is no longer in the plan. Paid
rows are hidden by key, and this is why `paymentsForUser` keys a payment by
its pair (`paymentKey`) rather than its position: the same transaction has to
be recognisable after a reload, and a positional key would hide the wrong row
once the list shifted. The Simplify Debts modal has no reload — it shrinks the
row in place, trusting the stability guarantee.

### Paying somebody the plan did not name

The plan is the *fewest* transfers that clear the group, not the only ones
that can. Maya was told to pay Sam, owed Dev a favour, and paid Dev instead —
a real payment the ledger should hold, and one the row-bound sheet cannot
express since it fixes the counterparty. `OffPlanPaymentSheet.tsx` covers it:
**Record a payment to someone else…** under the list on `/settle`, and
**Someone else…** in the Simplify Debts modal's footer (offered even when the
plan is empty, since being square today does not stop somebody paying ahead).

- **Both sides are pickable**, not just "who you paid". The modal already
  lets a member record a payment between two other people, and one sheet
  serving both surfaces beats two that drift. The payer defaults to you.
- **The roster is the group's own** (`GET /groups/{id}` on `/settle`, the
  `members`/`guests` props in the modal), not the plan's directory: somebody
  with no balance is not in the plan but can still be paid. The endpoint
  returns only unclaimed guests — a claimed one is already the member who
  claimed it. Venmo handles still come from the plan's directory, which is
  where they live.
- **`/settle` adds a group picker** when there is more than one group, since
  a settlement is an expense and an expense belongs to a group; the currency
  follows the group. A roster is tagged with the group it was loaded for and
  only ever read against that group, because ids repeat across groups.
- Venmo is offered only when you are the payer — it is your Venmo that opens.
- The note reads `… · not one of the suggested payments`, and both surfaces
  **re-fetch the plan** afterwards rather than patching the list: this is the
  one case that legitimately re-plans (see *What legitimately does re-plan*
  above, and `test_off_plan_payment_still_reconciles`).

`utils/settleAmount.ts::settlementExpense` builds the expense for every path
that records a settlement from these screens, so the four of them cannot
disagree about what a settlement looks like.

## Money Received

The dual of an expense: a refund, a returned deposit, resold tickets — money
one person is holding that the others have a share of. Stored as an ordinary
expense row with `kind: "income"`, positive amount and positive splits; the
sign flips inside every ledger loop (`utils/balances.py::ledger_sign`), so
the receiver ends up owing the split participants instead of the other way
round.

- **Entry points**: the Expense/Money received toggle in AddExpenseModal (and
  its editing twin in ExpenseDetailModal), plus a dedicated row on the FAB
  sheet that opens the modal already in income mode. Receipt scanning and
  ITEMIZED splits are not offered for income, and the backend holds the same
  line (`amount > 0`, no ITEMIZED — 400 on both POST and PUT).
- **Balance effect**: the receiver's balance goes down by the shares of
  everyone else; each participant's goes up. Income is a real ledger event,
  so unlike a settlement it stays in the simplify anchor ledger — recording
  one legitimately re-plans the group.
- **Summary & CSV**: the consumption summary (authed and public) excludes
  income along with settlements — receiving money back is not consuming. The
  balance-sheet CSV keeps income rows in, sign-flipped, with the EXPENSE row
  noted "money received" and each SPLIT row noting that its sign is reversed
  in CONSUMPTION/PAID; every CHECKS row still reconciles.

## Repeating Expenses

Rent, utilities and subscriptions that add themselves. Set up by choosing how
often on the New expense form (weekly, every 2 weeks, monthly, every 3 months,
yearly) and managed on `/recurring`, linked from Activity, from a group with
any, and from the details of an expense one added.

- **Posting has no scheduler.** The Fly machine suspends when idle, so a timer
  would not run. `utils/recurring.py::post_due_expenses` is an app-wide
  dependency: the first request after something falls due adds it before being
  answered, and a quiet spell is caught up in full. Each expense is dated the
  day it was due and gets that day's exchange rate. The check runs at most once
  a minute; pytest overrides it off (see `conftest.py::no_recurring_check`).
- **Nothing is added twice.** Moving `next_date` on with a conditional UPDATE is
  the claim to that post, in the same transaction as the expense.
- **Dates count from `start_date`**, never from the previous post, so the 31st
  comes back after a short month. "Today" is the creator's, from the time zone
  their browser reported. `utils/recurring.ts` ports the date maths for the
  preview on the form; its tests share the backend's cases.
- **No surprise backfill.** A first date in the past adds that one and moves to
  the next date still to come. Resuming skips whatever fell due while paused.
- **Edits apply to future posts only.** A new amount is re-divided the way the
  old one was, except EXACT, which is refused. Changing the people means
  stopping it and adding it again.
- **When people change**, a schedule follows a guest who becomes an account, and
  pauses with `needs_attention` if somebody on it can no longer be charged. A
  removed guest's id is replaced with 0, because SQLite reuses freed ids.
  Deleting a group deletes its schedules.
- **Who can manage one**: anyone in the group; outside a group, its creator.
- **Not offered** for settlements, itemized or receipt bills, or expenses with
  ad-hoc guests, and setting one up needs a connection.

## Dark Mode

System-wide dark theme with user preference persistence.

**Theme Context ([ThemeContext.tsx](../frontend/src/ThemeContext.tsx)):**
- React Context API for global theme state
- Persists preference to localStorage
- Falls back to system preference if no saved preference
- Applies 'dark' class to `<html>` element

**Preference Priority:**
1. User's saved preference in localStorage
2. System preference from `prefers-color-scheme` media query
3. Default: light mode

**Theme Toggle:**
- Button in sidebar footer
- Sun icon (yellow) when in dark mode → click for light
- Moon icon (gray) when in light mode → click for dark

**Styling:**
- Tailwind CSS v4 with `@variant dark (&:where(.dark, .dark *));`
- All components use `dark:` variants for dark mode styles

## Currency Enhancements

### Additional Currencies

Added support for:
- **CNY** - Chinese Yuan (Renminbi) 🇨🇳
- **HKD** - Hong Kong Dollar 🇭🇰

### Currency Flags

Visual currency selector with flag emojis:
- USD 🇺🇸, EUR 🇪🇺, GBP 🇬🇧, JPY 🇯🇵, CAD 🇨🇦, CNY 🇨🇳, HKD 🇭🇰

### Recently-Used Sorting

Currency selectors show recently-used currencies first:
- Stored in localStorage
- Top 3 recent currencies sorted to top

```typescript
// Save currency usage
const recentCurrencies = JSON.parse(localStorage.getItem('recentCurrencies') || '[]');
recentCurrencies.unshift(selectedCurrency);
localStorage.setItem('recentCurrencies', JSON.stringify(recentCurrencies.slice(0, 3)));
```

## Venmo Hand-off on Settle Up

Splitwiser records that a debt was settled; it never moves money. This closes
the gap between the two by handing the payment to Venmo with the recipient,
amount and note already filled in, so nobody retypes a figure they might get
wrong.

### Setting a handle

- `User.venmo_username` — nullable, no default. Absent means "I haven't set
  one", which is the right starting state for every existing user.
- Set from Account settings. The server strips a leading `@` and surrounding
  whitespace, so pasting `@maya-chen` straight off Venmo works.
- An **empty** value clears the handle; **omitting** the field leaves it alone.
  That distinction matters because saving any other part of the profile must
  not wipe it.
- Validation is deliberately loose beyond the obvious unsafe characters
  (`[A-Za-z0-9_-]`, max 30). Venmo owns the rules for what handles exist and
  has changed them before — rejecting a handle somebody actually has would be
  worse than letting a bad one through, where the link just lands on a Venmo
  page that says no such user.

### Who can see it

Two audiences, both people you already share money with:

- **Friends** — `GET /friends` carries `venmo_username`.
- **Fellow group members** — `GET /simplify_debts/{group_id}` returns a
  `participants` array beside `transactions`, giving each id a `display_name`
  and `venmo_username`. That endpoint already requires group membership, which
  is exactly the right gate. It also fixes an older wart: the settle screen
  could only name people from the friends list, so a group member you had not
  befriended read as "Person 7".

- **Whoever holds a tab's link** — `GET /public/tabs/{share_token}` returns
  `host_name` and `host_venmo_username`. This is the one unauthenticated
  audience, and it is a deliberate carve-out rather than a loosening: a tab is
  precisely where you owe somebody you may have just met, with no group, no
  friendship and often no second meeting, so the link is the only channel
  there is. Narrow in three ways — only the **host's** handle, never another
  claimer's; only while the token is live, since a revoked or expired one is
  refused before the payload is built; and never on a *group* share link,
  which `test_venmo_username.py` still asserts.

  "Host" means whoever fronted the bill, which is not always the person who
  opened the tab — see *Who paid* in `docs/TABS.md`. When that person has no
  Splitwiser account the handle comes off their seat rather than a `User` row,
  which is the case the seat-level handle exists for: everyone at the table
  owes somebody who is not in the app at all, and the link is the only way to
  tell them where to send it.

Group share links remain closed: a handle must not ride along with a link to a
standing group's whole history.

### Where it appears

Settling up is not one screen, so the hand-off is not one button. Every surface
that offers to settle a specific debt offers to hand it to Venmo, rendered by
the shared `frontend/src/components/VenmoButton.tsx`:

| Surface | Reached from | Figure handed over |
| --- | --- | --- |
| `routes/SettleUpPage.tsx` | `/settle` — the FAB, the overview, the mobile balances card | One payment inside one group |
| `SimplifyDebtsModal.tsx` | A group's **Settle up** (header on desktop, footer on mobile) | One payment inside that group |
| `SettleUpModal.tsx` | A person's **Settle up** | The amount being typed, to that person |
| `components/SettleAmountSheet.tsx` | **Different amount…** under a plan row | The figure being typed against that row's debt |
| `components/OffPlanPaymentSheet.tsx` | **Record a payment to someone else…** / **Someone else…** | The figure being typed, only when you are the payer |
| `routes/OverviewPage.tsx` | The "Clear it in N payments" card | One person's balance, netted across groups |
| `routes/TabClaimPage.tsx` | A tab's share link — no account, no shell | The claimer's own share, paid to the host |

Two things stay true wherever it appears. Only debts the signed-in user is
party to get a button — `SimplifyDebtsModal` lists the whole group's payments,
including ones between two other people, and those are somebody else's to make.
And the hand-off never stands in for recording: each surface keeps its own
"Mark as paid" or **Save** beside it.

Rows that only *navigate* to a settle surface — the people list, a person's
balance card — deliberately have no button. They lead somewhere that does. The
tab board and the pass-the-phone screen have none either: both are the host's
own device, and the host is the one being paid.

The claim page carries one extra caution the others do not need. While the tab
is open the figure is provisional — unclaimed lines spread across everyone at
the table, so a share sent halfway through claiming is a share sent short. The
button says so until the tab closes and the number is final.

### The link

Built by `frontend/src/utils/venmo.ts`:

```
https://venmo.com/?txn=pay&audience=private&recipients=<handle>&amount=<dollars>&note=<note>
```

- **`txn`** is `pay` when you owe them and `charge` when they owe you, so the
  button reads "Pay with Venmo" or "Ask on Venmo".
- **The app scheme first, https as the fallback.** `buildVenmoLinks` returns
  both — `venmo://paycharge?<same query>` and the https form. On a touch device
  `openVenmo` fires the scheme, then falls back to https unless the page gets
  hidden first, since being backgrounded is what actually happens when another
  app takes over. Any of `visibilitychange`, `pagehide` or `blur` counts,
  because which one fires varies by browser. On a device with no coarse pointer
  there is no app to reach, so it skips the scheme and opens https directly
  rather than burning the timeout.
- The button is still a real `<a href>` pointing at the https link, so it can
  be copied, middle-clicked and opened in a new tab; the click handler only
  upgrades an ordinary left-click, and bows out on meta/ctrl/shift.
- **USD only.** Venmo has no notion of the other currencies this app supports,
  and pre-filling `52.14` from a EUR debt would ask for the wrong number of
  dollars. `buildVenmoLink` returns `null` for anything else and the UI says
  why rather than silently dropping the button.
- The note is plain ASCII: it lands in a Venmo memo, where a middot arrives as
  `%C2%B7`.

### It does not mark anything paid

Opening Venmo is not proof of payment — there is no callback and no way to
learn whether the transfer went through. "Mark as paid" stays a separate,
deliberate action that records the settlement expense exactly as before. The
row says so in as many words. `VenmoButton` also cancels its pending app→web
fallback on unmount, so dismissing a modal mid-hand-off cannot navigate the
page out from under you a second later.

### When there is no button

- **Guests** — no account, so no handle to reach. Nothing is said, because
  there is nothing the viewer could do about it.
- **Somebody who hasn't set a handle** — likewise silent. Whether they publish
  one is their business, not a fault in the debt.
- **A debt in another currency** — this one *is* explained, by
  `venmoUnavailableNote(currency)`: it is a fact about Venmo the viewer can act
  on by settling another way.
- **A payment between two other people** — real, shown, but not this user's to
  make.
