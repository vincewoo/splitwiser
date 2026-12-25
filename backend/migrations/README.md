# Database Migrations

This directory contains database migration scripts for Splitwiser.

## Quick Start

### For Direct/Local Installations

```bash
cd backend
./migrations/migrate.sh
```

For Fly.io deployments, you can run migrations by SSH-ing into the container unless you've set up a release command.


---

## Migration: Add expense soft delete

**File:** `add_expense_soft_delete.py` (runs on every boot from `start.sh`)

Adds `deleted_at` and `deleted_by_id` to `expenses`, both NULL, so every existing
expense stays live. The app creates the `expense_events` table as it starts.

Rolling back to a build from before this needs care: old code ignores the
columns, so expenses deleted since would count again.

---

## Migration: Add Google OAuth

**File:** `add_google_oauth.py`
**Date:** 2026-01-22
**Purpose:** Add Google OAuth support for "Sign in with Google" functionality

### What This Migration Does

Adds three columns to the `users` table:
- `google_id` (TEXT, unique, nullable) - Google's unique user ID for OAuth lookups
- `google_picture` (TEXT, nullable) - Profile picture URL from Google
- `auth_provider` (TEXT, default 'local') - Authentication method: 'local', 'google', or 'both'

Also creates an index on `google_id` for fast OAuth lookups.

### Usage

#### Preview Changes (Dry Run)

```bash
cd backend
python migrations/add_google_oauth.py --dry-run
```

#### Run Migration

```bash
cd backend
python migrations/add_google_oauth.py
```

### Related Configuration

After running the migration, configure Google OAuth by setting environment variables:

**Backend:**
```bash
GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
```

**Frontend:**
```bash
VITE_GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
```

---

## Migration: Add Member Management

**File:** `add_member_management.py`
**Date:** 2025-12-29
**Purpose:** Add member management support to enable balance aggregation for registered users

### What This Migration Does

Adds two columns to the `group_members` table:
- `managed_by_id` (INTEGER, nullable) - ID of the manager (user or guest)
- `managed_by_type` (TEXT, nullable) - Type of manager ('user' or 'guest')

These columns enable registered members to have their balances aggregated with another member or guest for easier settlement tracking.

### Usage

#### Preview Changes (Dry Run)

Before running the migration, you can preview what will change:

```bash
cd backend
python migrations/add_member_management.py --dry-run
```

#### Run Migration (Default Database)

To run the migration on the default `db.sqlite3` database:

```bash
cd backend
python migrations/add_member_management.py
```

#### Run Migration (Custom Database Path)

To run the migration on a specific database:

```bash
cd backend
python migrations/add_member_management.py --db-path /path/to/production.db
```

### Safety Features

The migration script includes several safety features:

1. **Idempotent** - Can be run multiple times safely; checks if columns already exist
2. **Transactional** - Uses database transactions; rolls back on error
3. **Verification** - Verifies changes were applied correctly
4. **Data integrity** - Checks that no rows were lost during migration
5. **Dry run mode** - Test the migration without making changes
6. **Error handling** - Clear error messages and automatic rollback on failure

### Before Running on Production

1. **Backup your database:**
   ```bash
   cp db.sqlite3 db.sqlite3.backup.$(date +%Y%m%d_%H%M%S)
   ```

2. **Test with dry run:**
   ```bash
   python migrations/add_member_management.py --dry-run
   ```

3. **Run migration:**
   ```bash
   python migrations/add_member_management.py
   ```

4. **Verify application works:**
   - Start the backend server
   - Test member management features
   - Check balance calculations

### Rollback (If Needed)

If you need to rollback this migration:

```bash
# Restore from backup
cp db.sqlite3.backup.YYYYMMDD_HHMMSS db.sqlite3
```

Note: Since SQLite doesn't support DROP COLUMN in older versions, manual rollback requires restoring from backup.

### Exit Codes

- `0` - Migration completed successfully
- `1` - Migration failed or was cancelled

### Example Output

```
Starting migration...
Database: db.sqlite3

✓ Checking if group_members table exists...
  Found 15 existing group members

Changes to be applied:
  1. Add managed_by_id column
  2. Add managed_by_type column

Adding managed_by_id column...
✓ managed_by_id column added
Adding managed_by_type column...
✓ managed_by_type column added

Verifying changes...
✓ All changes verified successfully

✓ Migration completed successfully!

Summary:
  - Database: db.sqlite3
  - Group members: 15
  - Columns added: 2
```

### Related Changes

This migration is part of the member management feature that also includes:
- Backend API endpoints for managing member relationships
- Frontend UI for setting/removing member managers
- Balance aggregation logic for managed members

See commit: "Add member management feature for registered users"
