#!/usr/bin/env python3
"""
Migration: take guests out of groups that no longer exist.

Deleting a group used to leave its guests behind with the old `group_id`, and
SQLite hands a freed rowid straight back to the next insert, so the next group
anybody created could open with a stranger's guests already in it.

`delete_group` now moves the guests to group 0 on the way out. This moves the
ones already stranded, before a new group is given their id. The rows are kept
because the expenses that outlived the group still name these guests.

It cannot repair an id that was already reused: from the data alone, an
inherited guest looks the same as one added on purpose.

Usage:
  python migrations/detach_guests_from_deleted_groups.py --dry-run
  python migrations/detach_guests_from_deleted_groups.py [--db-path path/to/db.sqlite3]
"""

import argparse
import os
import sqlite3
import sys

DATA_DIR = os.getenv(
    "DATA_DIR", os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
)
DEFAULT_DB_PATH = os.path.join(DATA_DIR, "db.sqlite3")

# models.DELETED_GROUP_ID, spelled out so this file keeps meaning what it
# meant when it ran.
DELETED_GROUP_ID = 0

STRANDED = "group_id != ? AND group_id NOT IN (SELECT id FROM groups)"


def migrate(db_path: str, dry_run: bool = False) -> int:
    if not os.path.exists(db_path):
        print(f"✗ Database not found: {db_path}")
        return 1

    conn = sqlite3.connect(db_path)
    cursor = conn.cursor()

    try:
        cursor.execute(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table'"
            " AND name IN ('groups', 'guest_members')"
        )
        if cursor.fetchone()[0] != 2:
            print("• group tables not present yet — nothing to do.")
            return 0

        cursor.execute(
            f"SELECT COUNT(*) FROM guest_members WHERE {STRANDED}",
            (DELETED_GROUP_ID,),
        )
        stranded = cursor.fetchone()[0]

        if dry_run:
            print(f"Dry run: would detach {stranded} guest(s) from deleted groups.")
            return 0

        cursor.execute(
            f"UPDATE guest_members SET group_id = ? WHERE {STRANDED}",
            (DELETED_GROUP_ID, DELETED_GROUP_ID),
        )
        conn.commit()
        print(f"✓ Detached {stranded} guest(s) from deleted groups.")
        return 0

    except sqlite3.Error as error:
        conn.rollback()
        print(f"✗ Migration failed, database not modified: {error}")
        return 1
    finally:
        conn.close()


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Take guests out of groups that no longer exist."
    )
    parser.add_argument("--db-path", default=DEFAULT_DB_PATH)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    print(f"Database: {args.db_path}")
    return migrate(args.db_path, args.dry_run)


if __name__ == "__main__":
    sys.exit(main())
