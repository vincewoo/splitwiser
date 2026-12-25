import sqlite3
from pathlib import Path

from migrations.add_expense_kind import run_migration as add_expense_kind
from migrations.add_expense_soft_delete import run_migration as add_soft_delete
from migrations.add_tab_offapp_payer import run_migration as add_offapp_payer
from migrations.add_tab_participant_name_uniqueness import migrate as migrate_tab_names
from migrations.add_venmo_username import run_migration
from migrations.detach_guests_from_deleted_groups import migrate as detach_guests
from migrations.detach_tabs_from_deleted_expenses import migrate as detach_tabs
from models import DELETED_GROUP_ID


def _tab_participants_db(path, rows):
    with sqlite3.connect(path) as connection:
        connection.execute(
            """
            CREATE TABLE tab_participants (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                tab_id INTEGER NOT NULL,
                display_name VARCHAR NOT NULL,
                user_id INTEGER,
                claim_token VARCHAR NOT NULL UNIQUE,
                joined_at DATETIME NOT NULL
            )
            """
        )
        connection.executemany(
            "INSERT INTO tab_participants (tab_id, display_name, claim_token,"
            " user_id, joined_at) VALUES (?, ?, ?, ?, '2026-01-01')",
            [(*row, None) if len(row) == 3 else row for row in rows],
        )


def test_venmo_migration_adds_column_and_is_idempotent(tmp_path):
    db_path = tmp_path / "splitwiser.sqlite3"
    with sqlite3.connect(db_path) as connection:
        connection.execute("CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT)")

    run_migration(str(db_path))
    run_migration(str(db_path))

    with sqlite3.connect(db_path) as connection:
        columns = {
            row[1]: row
            for row in connection.execute("PRAGMA table_info(users)").fetchall()
        }

    assert "venmo_username" in columns
    assert columns["venmo_username"][3] == 0


def test_startup_runs_venmo_migration():
    start_script = Path(__file__).parents[2] / "start.sh"

    assert (
        'python migrations/add_venmo_username.py --db-path "$DATABASE_PATH"'
        in start_script.read_text()
    )


def test_tab_name_migration_clears_duplicates_and_is_idempotent(tmp_path):
    db_path = tmp_path / "splitwiser.sqlite3"
    _tab_participants_db(
        db_path,
        [
            # One tab that already carries the bug: three rows, one person.
            (1, "Maya", "t1"),
            (1, "maya", "t2"),
            (1, " Maya ", "t3"),
            (1, "Sam", "t4"),
            # A different tab is allowed its own Maya.
            (2, "Maya", "t5"),
        ],
    )

    assert migrate_tab_names(str(db_path)) == 0
    assert migrate_tab_names(str(db_path)) == 0

    with sqlite3.connect(db_path) as connection:
        names = dict(
            connection.execute("SELECT claim_token, display_name FROM tab_participants")
        )
        indexes = {
            row[0]
            for row in connection.execute(
                "SELECT name FROM sqlite_master WHERE type='index'"
            )
        }

    # The earliest row keeps its name; later ones are made distinct rather than
    # merged, since they may hold claims that are genuinely someone else's, and
    # they keep the capitalization they were typed with.
    assert names["t1"] == "Maya"
    assert names["t2"] == "maya (2)"
    assert names["t3"] == "Maya (3)"
    assert names["t4"] == "Sam"
    assert names["t5"] == "Maya"
    assert "ux_tab_participants_tab_name" in indexes

    # And the index now holds the line.
    with sqlite3.connect(db_path) as connection:
        try:
            connection.execute(
                "INSERT INTO tab_participants (tab_id, display_name, claim_token,"
                " joined_at) VALUES (1, 'MAYA', 't6', '2026-01-01')"
            )
        except sqlite3.IntegrityError:
            pass
        else:
            raise AssertionError("a duplicate name was accepted")


def test_tab_name_migration_detaches_a_repeated_account(tmp_path):
    """
    No released code path seats one account twice, but the index cannot be
    created if one ever did — and a failure here stops the container booting.
    """
    db_path = tmp_path / "splitwiser.sqlite3"
    _tab_participants_db(
        db_path,
        [
            (1, "Vince", "t1", 7),
            (1, "Vince from work", "t2", 7),
            (1, "Maya", "t3", 8),
            (2, "Vince", "t4", 7),
        ],
    )

    assert migrate_tab_names(str(db_path)) == 0

    with sqlite3.connect(db_path) as connection:
        seats = dict(
            connection.execute("SELECT claim_token, user_id FROM tab_participants")
        )

    # The later seat keeps its claims, just not the account.
    assert seats["t1"] == 7
    assert seats["t2"] is None
    assert seats["t3"] == 8
    # Another tab may of course seat the same account.
    assert seats["t4"] == 7


def test_tab_name_migration_on_a_database_without_tabs(tmp_path):
    """The tables are created by init_db, which may not have run yet."""
    db_path = tmp_path / "splitwiser.sqlite3"
    with sqlite3.connect(db_path) as connection:
        connection.execute("CREATE TABLE users (id INTEGER PRIMARY KEY)")

    assert migrate_tab_names(str(db_path)) == 0


def test_startup_runs_tab_name_migration():
    start_script = Path(__file__).parents[2] / "start.sh"

    assert (
        'python migrations/add_tab_participant_name_uniqueness.py'
        ' --db-path "$DATABASE_PATH"' in start_script.read_text()
    )


def _tabs_and_expenses_db(path, tabs, expenses):
    with sqlite3.connect(path) as connection:
        connection.execute(
            """
            CREATE TABLE tabs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name VARCHAR NOT NULL,
                created_by_id INTEGER NOT NULL,
                expense_id INTEGER
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE expenses (
                id INTEGER PRIMARY KEY,
                group_id INTEGER,
                created_by_id INTEGER
            )
            """
        )
        connection.executemany(
            "INSERT INTO tabs (id, name, created_by_id, expense_id)"
            " VALUES (?, ?, ?, ?)",
            tabs,
        )
        connection.executemany(
            "INSERT INTO expenses (id, group_id, created_by_id) VALUES (?, ?, ?)",
            expenses,
        )


def test_detach_migration_clears_only_the_links_that_cannot_be_real(tmp_path):
    db_path = tmp_path / "splitwiser.sqlite3"
    _tabs_and_expenses_db(
        db_path,
        tabs=[
            # The reported bug: expense 10 was deleted, and the rowid came back
            # for the next tab's close. Two tabs now claim it; the later wins.
            (1, "Bar Sol", 7, 10),
            (2, "Taberna Real", 7, 10),
            # A tab whose expense was deleted outright.
            (3, "Cervejaria", 7, 11),
            # A reused rowid that went to a group expense.
            (4, "Pastelaria", 7, 12),
            # ...and to another account's expense.
            (5, "Adega", 7, 13),
            # An honest link, and an open tab that has no expense at all.
            (6, "Marisqueira", 7, 14),
            (7, "Still going", 7, None),
        ],
        expenses=[(10, None, 7), (12, 3, 7), (13, None, 8), (14, None, 7)],
    )

    assert detach_tabs(str(db_path)) == 0
    assert detach_tabs(str(db_path)) == 0

    with sqlite3.connect(db_path) as connection:
        links = dict(connection.execute("SELECT id, expense_id FROM tabs"))

    assert links == {1: None, 2: 10, 3: None, 4: None, 5: None, 6: 14, 7: None}


def test_detach_migration_on_a_database_without_tabs(tmp_path):
    db_path = tmp_path / "splitwiser.sqlite3"
    with sqlite3.connect(db_path) as connection:
        connection.execute("CREATE TABLE users (id INTEGER PRIMARY KEY)")

    assert detach_tabs(str(db_path)) == 0


def test_detach_migration_dry_run_writes_nothing(tmp_path):
    db_path = tmp_path / "splitwiser.sqlite3"
    _tabs_and_expenses_db(
        db_path, tabs=[(1, "Bar Sol", 7, 10)], expenses=[]
    )

    assert detach_tabs(str(db_path), dry_run=True) == 0

    with sqlite3.connect(db_path) as connection:
        assert connection.execute("SELECT expense_id FROM tabs").fetchone()[0] == 10


def test_startup_runs_detach_migration():
    start_script = Path(__file__).parents[2] / "start.sh"

    assert (
        'python migrations/detach_tabs_from_deleted_expenses.py'
        ' --db-path "$DATABASE_PATH"' in start_script.read_text()
    )


def _tabs_and_participants_db(path):
    """A schema as it stood before off-app payers and paid tracking."""
    with sqlite3.connect(path) as connection:
        connection.execute(
            """
            CREATE TABLE tabs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name VARCHAR NOT NULL,
                created_by_id INTEGER NOT NULL,
                payer_id INTEGER
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE tab_participants (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                tab_id INTEGER NOT NULL,
                display_name VARCHAR NOT NULL,
                user_id INTEGER,
                claim_token VARCHAR NOT NULL UNIQUE,
                joined_at DATETIME NOT NULL
            )
            """
        )
        connection.execute(
            "INSERT INTO tabs (name, created_by_id, payer_id) VALUES ('Bar Sol', 7, NULL)"
        )
        connection.execute(
            "INSERT INTO tab_participants (tab_id, display_name, claim_token, joined_at)"
            " VALUES (1, 'Dana', 'tok', '2026-01-01')"
        )


def _columns(db_path, table):
    with sqlite3.connect(db_path) as connection:
        return {row[1] for row in connection.execute(f"PRAGMA table_info({table})")}


def test_offapp_payer_migration_adds_columns_and_is_idempotent(tmp_path):
    db_path = tmp_path / "splitwiser.sqlite3"
    _tabs_and_participants_db(db_path)

    add_offapp_payer(str(db_path))
    add_offapp_payer(str(db_path))

    assert "payer_participant_id" in _columns(db_path, "tabs")
    assert {"venmo_username", "paid", "paid_at"} <= _columns(
        db_path, "tab_participants"
    )


def test_offapp_payer_migration_leaves_existing_rows_meaning_what_they_did(tmp_path):
    """No named payer (the creator is assumed) and nobody marked paid."""
    db_path = tmp_path / "splitwiser.sqlite3"
    _tabs_and_participants_db(db_path)

    add_offapp_payer(str(db_path))

    with sqlite3.connect(db_path) as connection:
        assert connection.execute(
            "SELECT payer_participant_id FROM tabs"
        ).fetchone() == (None,)
        assert connection.execute(
            "SELECT paid, paid_at, venmo_username FROM tab_participants"
        ).fetchone() == (0, None, None)


def test_offapp_payer_migration_dry_run_writes_nothing(tmp_path):
    db_path = tmp_path / "splitwiser.sqlite3"
    _tabs_and_participants_db(db_path)

    add_offapp_payer(str(db_path), dry_run=True)

    assert "payer_participant_id" not in _columns(db_path, "tabs")


def test_startup_runs_offapp_payer_migration():
    start_script = Path(__file__).parents[2] / "start.sh"

    assert (
        'python migrations/add_tab_offapp_payer.py --db-path "$DATABASE_PATH"'
        in start_script.read_text()
    )


def _expenses_db(path):
    """A schema as it stood before expenses carried a kind."""
    with sqlite3.connect(path) as connection:
        connection.execute(
            """
            CREATE TABLE expenses (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                description VARCHAR,
                amount INTEGER,
                is_settlement BOOLEAN DEFAULT 0
            )
            """
        )
        connection.executemany(
            "INSERT INTO expenses (description, amount, is_settlement) VALUES (?, ?, ?)",
            [
                ("Dinner", 9000, 0),
                ("Payment", 4500, 1),
                ("Groceries", 2300, 0),
                # No released writer leaves is_settlement NULL (the column was
                # added with DEFAULT 0), but a row written around that
                # migration's own deploy window could. It must land on
                # kind='expense', not vanish from kind-filtered SQL.
                ("Mystery", 700, None),
            ],
        )


def test_expense_kind_migration_adds_column_and_is_idempotent(tmp_path):
    db_path = tmp_path / "splitwiser.sqlite3"
    _expenses_db(db_path)

    add_expense_kind(str(db_path))
    add_expense_kind(str(db_path))

    assert "kind" in _columns(db_path, "expenses")
    with sqlite3.connect(db_path) as connection:
        kind_info = next(
            row
            for row in connection.execute("PRAGMA table_info(expenses)")
            if row[1] == "kind"
        )
    # NOT NULL with a default, so SQL filters on kind never drop NULL rows.
    assert kind_info[3] == 1
    assert kind_info[4] == "'expense'"


def test_expense_kind_migration_backfills_settlements(tmp_path):
    """Existing rows keep meaning what they did: settlements stay settlements."""
    db_path = tmp_path / "splitwiser.sqlite3"
    _expenses_db(db_path)

    add_expense_kind(str(db_path))
    add_expense_kind(str(db_path))

    with sqlite3.connect(db_path) as connection:
        kinds = dict(connection.execute("SELECT description, kind FROM expenses"))

    assert kinds == {
        "Dinner": "expense",
        "Payment": "settlement",
        "Groceries": "expense",
        "Mystery": "expense",
    }


def test_expense_kind_migration_heals_an_interrupted_run(tmp_path):
    """The column exists but the backfill never ran (a crash between the
    ALTER and the UPDATE): the unconditional backfill heals it on next boot."""
    db_path = tmp_path / "splitwiser.sqlite3"
    _expenses_db(db_path)
    with sqlite3.connect(db_path) as connection:
        connection.execute(
            "ALTER TABLE expenses ADD COLUMN kind TEXT NOT NULL DEFAULT 'expense'"
        )

    add_expense_kind(str(db_path))

    with sqlite3.connect(db_path) as connection:
        kinds = dict(connection.execute("SELECT description, kind FROM expenses"))

    assert kinds["Payment"] == "settlement"
    assert kinds["Dinner"] == "expense"


def test_expense_kind_migration_dry_run_writes_nothing(tmp_path):
    db_path = tmp_path / "splitwiser.sqlite3"
    _expenses_db(db_path)

    add_expense_kind(str(db_path), dry_run=True)

    assert "kind" not in _columns(db_path, "expenses")


def test_startup_runs_expense_kind_migration():
    start_script = Path(__file__).parents[2] / "start.sh"

    assert (
        'python migrations/add_expense_kind.py --db-path "$DATABASE_PATH"'
        in start_script.read_text()
    )


def test_detach_guests_migration_frees_only_guests_of_deleted_groups(tmp_path):
    db_path = tmp_path / "splitwiser.sqlite3"
    with sqlite3.connect(db_path) as connection:
        connection.execute("CREATE TABLE groups (id INTEGER PRIMARY KEY, name TEXT)")
        connection.execute(
            "CREATE TABLE guest_members"
            " (id INTEGER PRIMARY KEY, group_id INTEGER NOT NULL, name TEXT)"
        )
        connection.execute("INSERT INTO groups VALUES (1, 'Trip')")
        connection.executemany(
            "INSERT INTO guest_members VALUES (?, ?, ?)",
            [(1, 1, "Still here"), (2, 9, "Stranded")],
        )

    def groups():
        with sqlite3.connect(db_path) as connection:
            return connection.execute(
                "SELECT group_id FROM guest_members ORDER BY id"
            ).fetchall()

    assert detach_guests(str(db_path), dry_run=True) == 0
    assert groups() == [(1,), (9,)]

    assert detach_guests(str(db_path)) == 0
    assert detach_guests(str(db_path)) == 0
    assert groups() == [(1,), (DELETED_GROUP_ID,)]


def test_startup_runs_detach_guests_migration():
    start_script = Path(__file__).parents[2] / "start.sh"

    assert (
        'python migrations/detach_guests_from_deleted_groups.py'
        ' --db-path "$DATABASE_PATH"' in start_script.read_text()
    )


def test_soft_delete_migration_leaves_every_expense_live_and_is_idempotent(tmp_path):
    db_path = tmp_path / "splitwiser.sqlite3"
    _expenses_db(db_path)

    add_soft_delete(str(db_path), dry_run=True)
    assert "deleted_at" not in _columns(db_path, "expenses")

    add_soft_delete(str(db_path))
    add_soft_delete(str(db_path))
    assert {"deleted_at", "deleted_by_id"} <= _columns(db_path, "expenses")
    with sqlite3.connect(db_path) as connection:
        rows = connection.execute("SELECT deleted_at, deleted_by_id FROM expenses").fetchall()
    assert rows and set(rows) == {(None, None)}


def test_startup_runs_soft_delete_migration():
    start_script = Path(__file__).parents[2] / "start.sh"

    assert (
        'python migrations/add_expense_soft_delete.py --db-path "$DATABASE_PATH"'
        in start_script.read_text()
    )
