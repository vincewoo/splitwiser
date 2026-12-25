"""
Database migration: let a deleted expense be restored.

Deleting an expense used to erase it. It now sets these columns instead, and
every read leaves the row out until somebody restores it.

Adds:
    expenses.deleted_at    - when it was deleted; NULL means it is live
    expenses.deleted_by_id - the user who deleted it

Both nullable, so every existing expense stays live. The history itself is in
the new expense_events table, which the app creates as it starts. Expenses that already
existed get no made-up entries: their history starts with who added them, which
the expense records, at no stated time.

Usage:
    python migrations/add_expense_soft_delete.py [--dry-run] [--db-path <path>]
"""

import argparse
import os
import sqlite3
import sys
from pathlib import Path

DEFAULT_DB_PATH = Path(__file__).parent.parent / "db.sqlite3"

# (table, column, DDL type)
COLUMNS = [
    ("expenses", "deleted_at", "DATETIME"),
    ("expenses", "deleted_by_id", "INTEGER"),
]


def check_column_exists(cursor, table_name: str, column_name: str) -> bool:
    cursor.execute(f"PRAGMA table_info({table_name})")
    return column_name in [row[1] for row in cursor.fetchall()]


def run_migration(db_path: str, dry_run: bool = False) -> None:
    if not os.path.exists(db_path):
        print(f"❌ Database file not found: {db_path}")
        sys.exit(1)

    print(f"📂 Using database: {db_path}")

    conn = sqlite3.connect(db_path)
    cursor = conn.cursor()

    try:
        added = 0
        for table, column, ddl in COLUMNS:
            if check_column_exists(cursor, table, column):
                print(f"✅ {table}.{column} already exists. Nothing to do.")
                continue

            statement = f"ALTER TABLE {table} ADD COLUMN {column} {ddl}"
            if dry_run:
                print(f"   [DRY RUN] Would execute:\n   {statement}")
            else:
                cursor.execute(statement)
                added += 1
                print(f"🔄 Added {table}.{column}")

        if added and not dry_run:
            conn.commit()
            print(f"✅ Added {added} column(s). Every existing expense stays live.")
    finally:
        conn.close()


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Add soft-delete columns to expenses."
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
