# Changelog

All notable changes to the Splitwiser project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

## [Unreleased]

### Added

- **Group settings on desktop**: The person who created a group can now change
  its name, icon and currency on a computer, not only on a phone. Members who
  could never save those changes no longer see the button.
- **Deleting a group**: Group settings has a *Delete group* button. It says when
  the group isn't settled up, and what happens to its expenses.
- **Pull to refresh**: drag down from the top of any screen on mobile to
  refresh it. The installed app owns the viewport, so the browser's own
  pull-to-refresh never fired.
- **Settling for a different amount**: Every suggested payment on Settle up
  and in a group's Simplified debts now has a *Different amount…* beside *Mark
  as paid*, for when what changed hands was rounded, partial, or generous. The
  sheet starts from the suggested figure, says what the typed figure leaves
  outstanding (or, for an overpayment, that the payer is owed the extra), hands the same
  figure to Venmo, and records it with a note saying what it was measured
  against. A partially paid row stays on screen, smaller.
- **Paying someone the plan didn't name**: *Record a payment to someone
  else…* on Settle up and *Someone else…* in Simplified debts record a payment
  between any two people in a group — guests included, either side — for when
  what happened was not one of the suggested transfers. The plan is worked out
  again around it.

- **Tab breakdowns**: Every per-person total on a tab now opens onto the working
  behind it — their items, how many ways each shared line went, their share of
  anything nobody claimed, and their part of the tax and tip. On the host's
  board, the close screen, the claim link and the expense a closed tab became.
- **Results on the tab board**: A toggle switches the mobile board between the
  items and what everyone owes. Reaching that used to mean starting the close
  flow; the desktop board shows the breakdown under the grid.
- **A running total on the claim link**: Tapping *Your bit* expands it into an
  itemized breakdown that updates as items are claimed, so tax and tip stop
  arriving unexplained.
- **Tab detail in the expense modal**: An expense a tab closed into shows that
  breakdown inline instead of only offering a link to the tab board.

- **The receipt you actually photographed**: The scanned bill now appears
  wherever it belongs — as a thumbnail in the expense detail modal, in the
  desktop expense pane (which never showed it at all), and on the tab board
  above the printed lines it was parsed into. Tapping one opens it full size,
  and tapping again goes to actual size for reading small print. A receipt
  PDF is still offered as a link, since a PDF cannot go in an image.

- **Pass the phone**: For the table where nobody else has a device on them, the
  host's phone now goes round — a seat picker, then one person's own claim list
  at a time, with anyone who never opened the link seated by name on the spot.
  Reached from *Get picks* on the board, alongside sending the link and the QR.

- **Editable tax and tip on the receipt review screen**: both are now inline
  inputs, always visible and prefilled from the scan, where before they were a
  read-only summary that was hidden entirely when the scan read nothing.
  Clearing an input means "not on the receipt".
- **Static zoom on mobile**: pinch zoom is disabled app-wide. The viewport
  meta carries the flags, and an inline script cancels WebKit's gesture events
  for iOS Safari, which ignores that meta in-browser.

### Fixed

- **Share links showing different balances from the app**: when two people were
  set to settle up for each other, the public page moved both balances onto one
  of them. It also ignored the choice to show everything in the group's
  currency. Both views now come from the same calculation.
- **Converted breakdowns at the wrong rate**: the amounts listed for people
  somebody settles for were converted at a different exchange rate from the
  balance beside them. They now use the rate stored with each expense.
- **Offline changes no longer get lost**: reconnecting after the sign-in had
  expired, or closing the app mid-sync, could drop an expense without a word.
  Both now recover, and a change that really can't be saved says so.
- **An expense added offline shows up once you reconnect**, on the screen that
  is already open. A refresh in the background also no longer resets a payment
  or group you are partway through editing.
- **Google sign-in shuts out an unverified password**: somebody who registered
  your address first no longer keeps access once you sign in with Google. If
  you had set that password yourself, use *Forgot password* to choose a new one.
- **A deleted group's guests stay gone** instead of turning up in the next new
  group.
- **Email addresses ignore capitals**, so one address is one account.
- **A friend is listed once**, even if you add them while a request is pending.
- **An expense added from the FAB did not appear in the group until you left
  and came back**: the shell's add-expense modal refreshed the app-wide
  lists but not the group page's own fetch. Every screen-local fetch now
  follows the global refresh, so adding, editing, settling or pulling to
  refresh anywhere reaches the screen showing the affected data. Editing an
  expense from the Overview or Activity feed likewise now refreshes balances,
  not just the feed.
- **Settle up hid the wrong row after a payment**: paid rows were tracked by
  position, so once the list shifted the row below could vanish until the
  page reloaded. Rows are now tracked by the pair they settle — on Settle up
  and in Simplified debts, where an open amount sheet could otherwise have
  slid onto a different pair while another row was being recorded.
- **Simplified debts believed a refused payment had gone through**: a 4xx/5xx
  from the server still removed the row and closed the sheet. Both now stay,
  with the error.
- **Settlements recorded from Settle up said "You"**: the description is a
  shared record every member sees, so it now names the person, as the
  Simplified debts modal always did.
- **Anyone could post an expense into any group**: `POST /expenses` checked
  that the payer and the splits belonged to the group, but never that the
  caller did. It now requires membership, as editing and deleting already did.
- **Receipt links opening a blank tab**: *View receipt* opened a new tab that
  never loaded the image. The service worker, which vite-plugin-pwa points at
  `index.html` for every navigation by default, was answering the link with the
  app shell instead of letting the request reach the backend. Navigations to
  `/api/` are now the backend's alone, and the receipt renders in place anyway.
- **A group's expenses losing their receipts**: `GET /groups/{id}/expenses`
  never included `receipt_image_path`, so the schema default filled in null and
  every expense in a group came back looking as though it had never been
  photographed.
- **Receipt PDFs blocked by our own header**: `Content-Security-Policy` fell
  back to `default-src 'none'` for `object-src`, which is what Chrome checks
  the embedded viewer against when a PDF is opened directly.
- **Phantom payer on an open tab**: The first guest at the table was labelled as
  having paid the bill, because an unset payer and an account-less claimer were
  both null and matched each other.
- **A deleted tab haunting the next one**: Deleting the expense a tab closed
  into — the only way to be rid of a tab — left the tab pointing at that
  expense's id, and SQLite hands a freed id straight back to the next insert.
  The next expense was born wearing the dead tab's link, so its detail view
  showed that tab's items and people, and *Open the tab* led to the old bill.
  Deleting an expense now releases the link, and a boot-time migration clears
  the ones already recorded.

## [2.0.0] - 2026-01-01

### Added

#### Infrastructure Migration (Synology → Fly.io)
- **Complete Platform Migration**: Moved application from Synology NAS to Fly.io for improved scalability and reliability
- **Deployment Configuration**: Added `Dockerfile.fly`, `fly.toml`, and `.github/workflows/deploy.yml`
- **Continuous Deployment**: Automated deployment pipeline via GitHub Actions on push to main
- **Secrets Management**: Integrated Fly.io secrets for API keys and database credentials

#### Features
- **Itemized Tax & Tips**: Separated tax and tip fields in itemized expenses for more accurate splitting
- **Fly.io Support**: Added persistent volume storage for SQLite database on Fly.io
- **Documentation**: Updated README and DEPLOYMENT guides for the new infrastructure

### Fixed

- **Guest Claiming**: Fixed critical bugs where managed guests would disappear or unlink when claimed by a registered user
- **Date Timezones**: Resolved off-by-one day display issues caused by timezone discrepancies (normalized to UTC)
- **Public Expense View**: Fixed 401 Unauthorized error when viewing expense details via public share links
- **Infrastructure**: Removed legacy Synology deployment artifacts (`docker-compose.yml`, `query_prod_db.sh`)

### Changed

- **Refactoring**: Cleaned up project root by removing unused scripts and configuration files
- **Documentation**: Comprehensive updates to reflect the shift from Synology to Fly.io


### Added - 2025-12-29

#### Mark as Paid Feature in Simplify Debts Modal
- Added "Mark as Paid" button to each simplified transaction
- Clicking the button creates a payment expense that settles the debt
- Payment expenses automatically created with:
  - Title: "Payment (Payer → Payee)"
  - Icon: 🏦 (bank emoji)
  - Date: Today's date
  - Amount: Exact amount from simplified debt
  - Note: "Created by Simplify Debts"
- Transaction is removed from simplified debts list after payment is created
- Balances and expenses automatically refresh after payment
- Provides seamless flow from debt simplification to settlement

**Frontend Changes:**
- `frontend/src/SimplifyDebtsModal.tsx` - Added payment creation functionality
  - New `handleMarkAsPaid()` function to create settlement expenses
  - "Mark as Paid" button for each transaction with loading state
  - Optimistic UI updates (removes transaction after successful payment)
- `frontend/src/GroupDetailPage.tsx` - Added `onPaymentCreated` callback to refresh data

**User Experience:**
- Users can now settle debts directly from the Simplify Debts modal
- No need to manually create payment expenses
- Clear audit trail with payment expenses in the expense list
- Icon and note make it easy to identify settlement payments

### Fixed - 2025-12-29

#### Critical: Fixed Exchange Rate Conversion in Debt Simplification
- **CRITICAL BUG FIX**: Fixed incorrect exchange rate conversion that was inflating/deflating balances
- The `calculate_net_balances` function was multiplying by exchange rate instead of dividing
- This caused simplified debts to be incorrect when expenses were in multiple currencies
- Exchange rates are stored as "1 USD = X of currency", so conversion to USD requires division
- Example: 322.51 CAD with rate 1.38 → should be 233.70 USD (dividing), not 445.06 USD (multiplying)

**Impact:**
- Groups with multi-currency expenses (CAD, EUR, etc.) had incorrect simplified debt amounts
- Balance display was correct (uses original currency), but debt simplification was wrong
- Discrepancies could be significant (30-50%+ difference in some cases)

**Backend Changes:**
- `backend/utils/balances.py:46` - Changed `amount_usd = split.amount_owed * rate` to `amount_usd = split.amount_owed / rate`
- Added clarifying comment about exchange rate direction

#### Fixed: Balance Display Now Uses Historical Exchange Rates
- **IMPORTANT**: Balance conversion now uses historical exchange rates instead of current rates
- Frontend was converting balances using current exchange rates from `/exchange_rates` endpoint
- This was inaccurate for historical expenses - e.g., a $100 CAD expense from 2024 was being converted using today's rate
- Backend now handles all currency conversion using the cached historical rates from when expenses were created

**Backend Changes:**
- `backend/routers/balances.py` - Added `convert_to` query parameter to `/groups/{group_id}/balances` endpoint
- When `convert_to` is specified, backend converts all balances using historical exchange rates
- Uses same `calculate_net_balances()` function as debt simplification for consistency

**Frontend Changes:**
- `frontend/src/services/api.ts` - Updated `getBalances()` to accept optional `convertTo` parameter
- `frontend/src/GroupDetailPage.tsx` - Removed all client-side currency conversion logic
- Now fetches pre-converted balances from backend when currency toggle changes
- Removed `exchangeRates` state and `convertCurrency()` function
- Simplified `renderBalances()` - backend handles all conversion

**User Impact:**
- Converted balance view now shows historically accurate amounts
- Matches the debt simplification amounts (both use historical rates)
- More accurate representation of what was actually owed at the time

#### Debt Simplification Now Respects Management Relationships
- Fixed debt simplification to properly aggregate managed members and guests with their managers
- Only "managers" (people who manage others) now appear in simplified transactions
- Created shared utility function `calculate_net_balances()` for consistent balance calculations
- Both balance display and debt simplification now use the same aggregation logic

**Backend Changes:**
- `backend/utils/balances.py` - New utility module with `calculate_net_balances()` function
- `backend/routers/balances.py` - Refactored both `get_group_balances` and `simplify_debts` to use shared utility
- Managed guests and members are now properly aggregated before debt simplification algorithm runs

**Technical Details:**
- The `calculate_net_balances()` function supports both single-currency and multi-currency modes
- Single-currency mode (with `target_currency` parameter) for debt simplification
- Multi-currency mode (without `target_currency`) for balance display
- Ensures consistent handling of claimed guests and management relationships

### Added - 2025-12-28

#### Debt Simplification UI
- Implemented frontend UI for the existing debt simplification backend feature
- Added "Simplify Debts" button in group balances section
- Created SimplifyDebtsModal to display optimized payment plan
- Shows minimum transactions needed to settle all balances in a group
- Uses group's default currency instead of hardcoding USD
- Visual payment flow showing who pays whom and how much
- Displays total transaction count and total amount to transfer
- Copy to clipboard functionality for easy sharing of payment plan
- Only shows when there are active balances in the group

**Frontend Changes:**
- `frontend/src/SimplifyDebtsModal.tsx` - New modal component for debt simplification
- `frontend/src/GroupDetailPage.tsx` - Added "Simplify Debts" button and modal integration
- `frontend/src/services/api.ts` - Added `balances.simplifyDebts()` API method
- Modal dynamically displays the group's default currency

**Backend Changes:**
- `backend/routers/balances.py:273` - Enhanced `GET /simplify_debts/{group_id}` endpoint
- Now uses group's `default_currency` instead of hardcoding USD
- Converts all balances to group's currency using historical exchange rates
- `backend/utils/currency.py` - Added `convert_currency()` function for arbitrary currency conversion

**Algorithm:**
- Uses greedy algorithm to minimize number of transactions
- Handles multi-currency groups by converting to group's default currency
- Preserves historical accuracy using cached exchange rates

#### Help & FAQ Page
- Added comprehensive in-app documentation covering all Splitwiser features
- Searchable FAQ with 8 major categories covering 35+ topics
- Collapsible sections with detailed explanations for complex features
- Special focus on unique features like historical exchange rate caching
- Explains currency conversion system, expense splitting, guest management, PWA features, and more
- Accessible via "Help & FAQ" button in sidebar footer

**Frontend Changes:**
- `frontend/src/HelpPage.tsx` - New comprehensive help page component
- `frontend/src/App.tsx` - Added `/help` route and sidebar navigation link
- Search functionality to quickly find relevant topics
- Organized by feature area: Currency, Expenses, Groups, Balances, PWA, Account, Tips, Dark Mode

**Coverage:**
- How historical exchange rate caching works and why it matters
- All 7 supported currencies with flags
- All 5 split types with detailed explanations
- Guest claiming and member management workflows
- Offline/PWA capabilities and limitations
- Security and authentication details
- Best practices and tips for organizing expenses

#### Member Management for Registered Users
- Added ability to manage registered users, similar to guest management
- Registered users can now have their balances aggregated with another member or guest
- Visual indicators show "Includes:" breakdown when viewing aggregated balances
- Labels in Group Detail Page distinguish between "Splitwisers" (registered users) and "Guests"

**Backend Changes:**
- `backend/models.py` - Added `managed_by_id` and `managed_by_type` to `GroupMember` model
- `backend/routers/members.py` - New endpoints for managing registered members:
  - `POST /groups/{group_id}/members/{member_id}/manage`
  - `DELETE /groups/{group_id}/members/{member_id}/manage`
- `backend/routers/balances.py` - Updated balance aggregation to include managed members

**Frontend Changes:**
- `frontend/src/ManageMemberModal.tsx` - New component for managing registered members
- `frontend/src/GroupDetailPage.tsx` - Added "Splitwisers" and "Guests" section headers
- Updated balance display to show aggregated balances for managed members

**Database Migration:**
```sql
ALTER TABLE group_members ADD COLUMN managed_by_id INTEGER;
ALTER TABLE group_members ADD COLUMN managed_by_type TEXT;
```

**Migration Scripts:**
- `backend/migrations/add_member_management.py` - Idempotent migration script
- `backend/migrations/migrate.sh` - Helper script for direct installations
- `backend/migrations/migrate-docker.sh` - Helper script for Docker deployments
- See [Migration README](backend/migrations/README.md) for detailed instructions

#### Progressive Web App (PWA) Support
- Added PWA manifest and service worker for installable app experience
- Supports offline functionality with local IndexedDB caching
- Added app icons and maskable icons for Android
- Dark mode theme support for iPhone PWA

**Frontend Changes:**
- `frontend/public/manifest.json` - PWA manifest configuration
- `frontend/src/db/schema.ts` - IndexedDB schema for offline storage
- `frontend/src/services/offlineApi.ts` - Offline API wrapper
- `frontend/src/services/syncManager.ts` - Background sync manager
- Added various icon sizes (192x192, 512x512, maskable)

**Features:**
- Install to home screen on mobile devices
- Offline expense creation and editing
- Automatic sync when connection restored
- Exchange rates cached for offline use

#### Enhanced Receipt Scanner (OCR V2)
- Improved receipt text parsing with spatial layout analysis
- Better handling of multi-line items
- Filters out false matches from receipt metadata (phone numbers, dates, totals)
- Warning message when receipt scanning unavailable offline

**Backend Changes:**
- `backend/ocr/parser_v2.py` - New spatial layout parser
- `backend/ocr/test_parser_comparison.py` - Parser comparison tests
- `backend/routers/receipts.py` - Updated to use V2 parser

**Improvements:**
- More accurate item extraction
- Better price matching
- Reduced false positives
- Handles complex receipt layouts

#### Mobile-Friendly Improvements
- Replaced browser `alert()`, `prompt()`, and `confirm()` dialogs with custom modals
- Fixed iOS keyboard issue for number inputs (shows numeric keypad)
- iOS share support using Web Share API
- Mobile-responsive dialogs and forms

**Frontend Changes:**
- `frontend/src/AddFriendModal.tsx` - Custom friend request modal
- `frontend/src/AddGuestModal.tsx` - Custom guest add modal
- `frontend/src/DeleteGroupConfirm.tsx` - Custom confirmation modal
- Fixed `inputMode="decimal"` for iOS number inputs

#### Currency Enhancements
- Added CNY (Chinese Yuan/RMB) support
- Added HKD (Hong Kong Dollar) support
- Currency flags displayed in selectors
- Recently-used currencies sorted to top of list
- Currency selector now shows flag emojis for better UX

**Backend Changes:**
- `backend/schemas.py` - Updated currency validation to include CNY and HKD
- Exchange rate fetching updated to support new currencies

**Frontend Changes:**
- `frontend/src/AddExpenseModal.tsx` - Currency selector with flags
- Currency preferences stored in localStorage

#### Public Group Sharing
- Allow logged-in users to join public groups via share link
- Redirect logic: if user is already a member, redirect to authenticated view
- Read-only public view for non-members
- Share button copies link to clipboard (Web Share API on mobile)

**Backend Changes:**
- `backend/routers/groups.py` - Updated public group access logic
- Auto-join functionality for logged-in users

**Frontend Changes:**
- `frontend/src/GroupDetailPage.tsx` - Smart redirect for group members
- Share button with native sharing on mobile

#### Visual & UX Enhancements
- Group and expense icons/emojis for personalization
- Improved dashboard look and feel
- Better group display with icons
- Favicon and page titles added
- Friend detail page to view expenses between two friends

**Features:**
- Custom emoji picker for groups
- Icon categories for expenses
- Visual polish across all pages

### Changed - 2025-12-28

#### Claimed Guest Display Fix
- Fixed display names for claimed guests throughout the application
- Claimed guests now show registered user's `full_name` instead of old `guest.name`
- Consistent naming across balance view, expenses, and friend lists

**Backend Changes:**
- `backend/utils/display.py` - New utility functions:
  - `get_guest_display_name()` - Returns claimed user's name if applicable
  - `get_participant_display_name()` - Unified participant naming
- Updated 15+ locations across routers to use helper functions:
  - `backend/routers/auth.py` - Transfer managed_by on claim
  - `backend/routers/balances.py` - Balance breakdown display
  - `backend/routers/groups.py` - 8 locations updated
  - `backend/routers/expenses.py` - 4 locations updated
  - `backend/routers/friends.py` - 2 locations updated

**Migration Scripts:**
- `backend/migrations/fix_management_after_claim.py` - Fixes existing data
- `backend/migrations/fix_claimed_guest_management.py` - Guest claiming fixes

**Documentation:**
- See [BUGFIX_CLAIMED_GUEST_DISPLAY.md](BUGFIX_CLAIMED_GUEST_DISPLAY.md) for detailed analysis

#### Backend Refactoring
- Major refactoring to modular router-based architecture
- Separated monolithic `main.py` into focused routers:
  - `backend/routers/auth.py` - Authentication endpoints
  - `backend/routers/groups.py` - Group management
  - `backend/routers/members.py` - Member and guest management
  - `backend/routers/expenses.py` - Expense CRUD
  - `backend/routers/balances.py` - Balance calculations
  - `backend/routers/friends.py` - Friend management
  - `backend/routers/receipts.py` - OCR receipt scanning
- Improved code organization and maintainability
- Shared dependencies in `backend/dependencies.py`

#### Authentication Improvements
- Fixed auth refresh token issue
- More robust token validation
- Better error handling for expired tokens

#### Date Handling
- Normalized all dates in database to remove time zone issues
- Fixed timezone shifting for expense dates
- Consistent date formatting across frontend and backend

#### Expense Features
- Allow payer to not participate in expense (pay on behalf of others)
- Separate tax and tip fields for itemized expenses
- Helpful breakdown display for itemized expenses
- Receipt image saving and display
- Notes field added to expenses
- Deleting expense now also deletes associated receipt image

**Backend Changes:**
- `backend/models.py` - Added `notes` and `receipt_image_path` fields
- Receipt images stored in `backend/receipts/` directory
- Nginx configuration updated for file serving

#### Guest Management Improvements
- Fixed bug with dropping managed guest users
- Guests can now manage other guests
- Improved UI for guest management
- Fixed claiming issues for managed guests

#### Offline Support
- Exchange rates refresh when expenses added/edited offline
- Better handling of offline state
- Sync queue for pending changes

### Fixed - 2025-12-28

- Fixed exchange rate update when expense date or currency changes
- Fixed participant toggle for current user in expense creation
- Fixed iOS group sharing with Web Share API
- Fixed iOS keyboard showing full keyboard instead of numpad for amounts
- Fixed false price matches from receipt metadata in OCR
- Fixed multi-line receipt item parsing
- Fixed build issues with TypeScript
- Fixed claimed guest name display across all views
- Fixed balance display for claimed users
- Fixed managed member claiming migrations
- Fixed auth refresh token handling
- Fixed timezone issues causing date shifts
- Fixed visual bugs in dashboard and group displays
- Fixed nginx file upload size limits for receipt images

### Added - 2025-12-10

#### Group Default Currency Feature
- Added `default_currency` field to Group model (defaults to USD)
- Currency validation in Pydantic schemas (supports USD, EUR, GBP, JPY, CAD)
- Currency selector dropdown in group creation form
- Edit Group modal now includes currency editor
- Expense creation automatically pre-fills currency from group's default
- Toggle button on Group Detail page to view balances in group's default currency
- Balance grouping by currency with clear section headers

**Backend Changes:**
- `backend/models.py` - Added `default_currency` column to `Group` model
- `backend/schemas.py` - Updated `GroupBase`, `GroupCreate`, `GroupUpdate` with currency field and validation
- `backend/main.py` - Updated group creation/update endpoints to handle `default_currency`

**Frontend Changes:**
- `frontend/src/App.tsx` - Added currency selector to group creation
- `frontend/src/EditGroupModal.tsx` - Added currency editor
- `frontend/src/AddExpenseModal.tsx` - Implemented automatic currency pre-fill from group default
- `frontend/src/GroupDetailPage.tsx` - Added balance grouping by currency and conversion toggle
- Updated Group TypeScript interfaces across all components

**Database Migration:**
```sql
ALTER TABLE groups ADD COLUMN default_currency TEXT DEFAULT 'USD';
```

#### Historical Exchange Rate Caching
- Expenses now cache their historical exchange rate at creation time
- Integration with Frankfurter API (free, no API key required)
- Fallback to static rates if API is unavailable
- `/exchange_rates` endpoint now fetches live rates from Frankfurter API

**Backend Changes:**
- `backend/models.py` - Added `exchange_rate` field to `Expense` model
- `backend/main.py` - Added three new functions:
  - `fetch_historical_exchange_rate()` - Fetches historical rates from Frankfurter API
  - `get_exchange_rate_for_expense()` - Wrapper with fallback logic
  - Updated `get_exchange_rates()` - Now fetches live rates from API
- Expense creation now automatically fetches and caches exchange rate for the expense date

**API Integration:**
- Frankfurter API (`https://api.frankfurter.app/`)
  - Historical rates back to 1999
  - No API key required
  - Maintained using European Central Bank data
  - Free for reasonable usage

**Database Migration:**
```sql
ALTER TABLE expenses ADD COLUMN exchange_rate TEXT;
```

**Benefits:**
- Accurate historical tracking of exchange rates
- Only one API call per expense (minimal API usage)
- Fast balance viewing (uses cached rates)
- Works offline with fallback to static rates

### Changed - 2025-12-10
- Balance display now groups by currency first, then by person
- Exchange rate endpoint now fetches live rates instead of using static values
- Group detail page UI enhanced with currency conversion toggle

### Technical Details

**Files Modified:**
- Backend: `models.py`, `schemas.py`, `main.py`
- Frontend: `App.tsx`, `GroupDetailPage.tsx`, `AddExpenseModal.tsx`, `EditGroupModal.tsx`
- Database: Added columns to `groups` and `expenses` tables

**Dependencies:**
- No new dependencies added (uses existing `requests` library for API calls)

**Testing:**
- Historical rate fetching tested for EUR, GBP on various dates
- Current rate endpoint tested and verified
- Database migrations completed successfully

**Known Limitations:**
- Frankfurter API supports EUR, USD, and other major currencies but not all world currencies
- Historical rates only available from 1999 onwards
- Existing expenses (created before this update) have NULL exchange_rate and will use fallback rates
