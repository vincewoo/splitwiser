"""
Database migration: link an expense to the schedule that added it.

Repeating expenses live in two new tables, ``recurring_expenses`` and
``recurring_expense_splits``, which ``init_db.py`` creates. The one change to
an existing table is

    expenses.recurring_expense_id - the schedule that added this row, or NULL

which lets an expense's details lead back to what keeps adding it. Existing
expenses were all entered by hand, so NULL is right for every one of them.

Safe to re-run.

Usage:
    python migrations/add_recurring_expenses.py [--dry-run] [--db-path <path>]
"""

import argparse
import os
import sqlite3
import sys
from pathlib import Path

DEFAULT_DB_PATH = Path(__file__).parent.parent / "db.sqlite3"

COLUMN_DDL = "ALTER TABLE expenses ADD COLUMN recurring_expense_id INTEGER"


def check_column_exists(cursor, table_name: str, column_name: str) -> bool:
    cursor.execute(f"PRAGMA table_info({table_name})")
    return column_name in [row[1] for row in cursor.fetchall()]


def run_migration(db_path: str, dry_run: bool = False) -> None:
    if not os.path.exists(db_path):
        print(f"❌ Database file not found: {db_path}")
        sys.exit(1)

    print(f"📂 Using database: {db_path}")

    conn = sqlite3.connect(db_path)
    try:
        cursor = conn.cursor()
        if check_column_exists(cursor, "expenses", "recurring_expense_id"):
            print("✅ expenses.recurring_expense_id already exists. Nothing to do.")
        elif dry_run:
            print(f"   [DRY RUN] Would execute:\n   {COLUMN_DDL}")
        else:
            cursor.execute(COLUMN_DDL)
            conn.commit()
            print("✅ Added expenses.recurring_expense_id")
    finally:
        conn.close()


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Link expenses to the recurring expense that added them."
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Show what would happen without changing the database",
    )
    parser.add_argument(
        "--db-path",
        default=str(DEFAULT_DB_PATH),
        help=f"Path to the SQLite database (default: {DEFAULT_DB_PATH})",
    )
    args = parser.parse_args()
    run_migration(args.db_path, args.dry_run)


if __name__ == "__main__":
    main()
