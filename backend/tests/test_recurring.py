"""Integration tests for recurring expenses."""

import sqlite3
from datetime import datetime, timezone

import pytest

import models
from auth import create_access_token
from migrations.add_recurring_expenses import run_migration
from utils import recurring


@pytest.fixture
def clock(monkeypatch):
    """Set the server's clock: ``clock("2027-01-15")`` or with a time."""
    def set_to(moment: str):
        at = datetime.fromisoformat(moment if "T" in moment else f"{moment}T12:00")
        monkeypatch.setattr(recurring, "_utcnow", lambda: at.replace(tzinfo=timezone.utc))
        # As if the minute between checks had passed.
        monkeypatch.setattr(recurring, "_last_check", None)
    set_to("2027-01-15")
    return set_to


@pytest.fixture(autouse=True)
def check_for_due(app_overrides, no_recurring_check):
    app_overrides.pop(recurring.post_due_expenses)


def _user(db, name):
    user = models.User(email=f"{name.lower()}@example.com", full_name=name, is_active=True)
    db.add(user)
    db.commit()
    return user


def _headers(user):
    return {"Authorization": f"Bearer {create_access_token(data={'sub': user.email})}"}


@pytest.fixture
def flat(db_session, test_user, clock):
    """A group of two, with a guest."""
    other = _user(db_session, "Robin")
    group = models.Group(name="Flat", created_by_id=test_user.id, default_currency="USD")
    db_session.add(group)
    db_session.flush()
    guest = models.GuestMember(group_id=group.id, name="Lodger", created_by_id=test_user.id)
    db_session.add_all([
        models.GroupMember(group_id=group.id, user_id=test_user.id),
        models.GroupMember(group_id=group.id, user_id=other.id),
        guest,
    ])
    db_session.commit()
    return {"group": group, "other": other, "guest": guest}


@pytest.fixture
def create(client, auth_headers, test_user, flat):
    def _create(expect=200, **overrides):
        body = {
            "description": "Rent",
            "amount": 200000,
            "currency": "USD",
            "date": "2027-01-15",
            "payer_id": test_user.id,
            "group_id": flat["group"].id,
            "split_type": "EQUAL",
            "splits": [
                {"user_id": test_user.id, "amount_owed": 100000},
                {"user_id": flat["other"].id, "amount_owed": 100000},
            ],
            "frequency": "monthly",
            **overrides,
        }
        response = client.post("/recurring", json=body, headers=auth_headers)
        assert response.status_code == expect, response.text
        return response.json()
    return _create


def _dates(db):
    return [e.date for e in db.query(models.Expense).order_by(models.Expense.id)]


def test_first_expense_is_added_now_and_balances_follow(client, auth_headers, create, flat, db_session):
    schedule = create()
    assert schedule["next_date"] == "2027-02-15"
    assert schedule["last_date"] == "2027-01-15"
    assert schedule["group_name"] == "Flat"
    assert [s["user_name"] for s in schedule["splits"]] == ["Test User", "Robin"]

    expenses = client.get(f"/groups/{flat['group'].id}/expenses", headers=auth_headers).json()
    assert [(e["description"], e["amount"], e["date"]) for e in expenses] == [
        ("Rent", 200000, "2027-01-15")
    ]
    balances = client.get(f"/groups/{flat['group'].id}/balances", headers=auth_headers).json()
    assert {b["full_name"]: b["amount"] for b in balances if b["amount"]} == {
        "Test User": 100000, "Robin": -100000,
    }


def test_a_future_first_date_waits(client, auth_headers, create, clock, db_session):
    assert create(date="2027-02-01")["next_date"] == "2027-02-01"
    assert _dates(db_session) == []
    clock("2027-02-01")
    client.get("/groups", headers=auth_headers)
    assert _dates(db_session) == ["2027-02-01"]


def test_a_past_first_date_does_not_fill_in_the_months_since(create, db_session):
    assert create(date="2026-09-20")["next_date"] == "2027-01-20"
    assert _dates(db_session) == ["2026-09-20"]


def test_the_first_request_after_a_quiet_spell_catches_up(client, auth_headers, create, flat, clock, db_session):
    create(date="2027-01-15")
    clock("2027-04-20")
    # The very response that triggers it already includes what was added.
    expenses = client.get(f"/groups/{flat['group'].id}/expenses", headers=auth_headers).json()
    assert sorted(e["date"] for e in expenses) == [
        "2027-01-15", "2027-02-15", "2027-03-15", "2027-04-15",
    ]
    client.get("/groups", headers=auth_headers)
    recurring._last_check = None
    client.get("/groups", headers=auth_headers)
    assert len(_dates(db_session)) == 4


def test_a_post_already_claimed_is_not_added_twice(create, clock, db_session):
    create()
    clock("2027-02-15")
    schedule = db_session.query(models.RecurringExpense).one()
    # Another request moved the date on after this one read the row.
    db_session.query(models.RecurringExpense).update(
        {"next_date": "2027-03-15"}, synchronize_session=False
    )
    assert schedule.next_date == "2027-02-15"
    recurring.post_schedule(db_session, schedule)
    assert _dates(db_session) == ["2027-01-15"]


def test_due_by_the_creators_calendar_not_the_servers(client, auth_headers, create, clock, db_session):
    create(date="2027-02-01", timezone="America/Los_Angeles")
    clock("2027-02-01T03:00")  # still 7 PM on January 31 in California
    client.get("/groups", headers=auth_headers)
    assert _dates(db_session) == []
    clock("2027-02-01T09:00")
    client.get("/groups", headers=auth_headers)
    assert _dates(db_session) == ["2027-02-01"]


def test_money_received_repeats_as_money_received(create, db_session):
    create(kind="income")
    assert db_session.query(models.Expense).one().kind == "income"


def test_each_post_uses_its_own_exchange_rate(client, auth_headers, create, clock, db_session, monkeypatch):
    monkeypatch.setattr(
        recurring, "get_exchange_rate_for_expense",
        lambda day, currency: {"2027-01-15": 1.1, "2027-02-15": 1.2}[day],
    )
    create(currency="EUR")
    clock("2027-02-15")
    client.get("/groups", headers=auth_headers)
    assert [e.exchange_rate for e in db_session.query(models.Expense)] == ["1.1", "1.2"]


@pytest.mark.parametrize("overrides, status", [
    ({"amount": 0}, 422),
    ({"split_type": "ITEMIZED"}, 422),
    ({"kind": "settlement"}, 422),
    ({"frequency": "hourly"}, 422),
    ({"date": "soon"}, 400),
    ({"currency": "ZZZ"}, 400),
    ({"amount": 150000}, 400),
])
def test_invalid_schedules_are_refused(create, overrides, status):
    create(expect=status, **overrides)


def test_somebody_outside_the_group_is_refused(client, create, db_session, flat):
    stranger = _user(db_session, "Stranger")
    create(expect=400, splits=[{"user_id": stranger.id, "amount_owed": 200000}])
    db_session.rollback()

    schedule = create()
    url = f"/recurring/{schedule['id']}"
    theirs = _headers(stranger)
    assert client.get("/recurring", headers=theirs).json() == []
    assert client.get(f"/recurring?group_id={flat['group'].id}", headers=theirs).status_code == 403
    assert client.patch(url, json={"amount": 5}, headers=theirs).status_code == 404
    assert client.post(f"{url}/pause", headers=theirs).status_code == 404
    assert client.post(f"{url}/resume", headers=theirs).status_code == 404
    assert client.delete(url, headers=theirs).status_code == 404


def test_any_group_member_can_manage_it(client, create, flat):
    schedule = create()
    robin = _headers(flat["other"])
    assert [s["id"] for s in client.get("/recurring", headers=robin).json()] == [schedule["id"]]
    assert client.post(f"/recurring/{schedule['id']}/pause", headers=robin).json()["active"] is False


def test_outside_a_group_only_the_creator_sees_it(client, auth_headers, create, flat, test_user, db_session):
    db_session.add(models.Friendship(user_id1=test_user.id, user_id2=flat["other"].id))
    db_session.commit()
    create(group_id=None)
    expense = db_session.query(models.Expense).one()
    robin = _headers(flat["other"])
    assert client.get("/recurring", headers=robin).json() == []
    # Robin is charged and sees the expense, but no link they cannot follow.
    assert client.get(f"/expenses/{expense.id}", headers=robin).json()["recurring_expense_id"] is None
    assert client.get(f"/expenses/{expense.id}", headers=auth_headers).json()["recurring_expense_id"]


def test_changes_apply_from_the_next_one(client, auth_headers, create, clock, db_session):
    schedule = create()
    updated = client.patch(
        f"/recurring/{schedule['id']}",
        json={"amount": 210001, "description": "Rent (new lease)", "next_date": "2027-02-01"},
        headers=auth_headers,
    ).json()
    assert [s["amount_owed"] for s in updated["splits"]] == [105001, 105000]
    clock("2027-03-01")
    client.get("/groups", headers=auth_headers)
    assert [(e.date, e.amount, e.description) for e in db_session.query(models.Expense)] == [
        ("2027-01-15", 200000, "Rent"),
        ("2027-02-01", 210001, "Rent (new lease)"),
        ("2027-03-01", 210001, "Rent (new lease)"),
    ]


def test_a_new_frequency_counts_from_the_next_date(client, auth_headers, create, clock, db_session):
    schedule = create()
    client.patch(f"/recurring/{schedule['id']}", json={"frequency": "weekly"}, headers=auth_headers)
    clock("2027-02-22")
    client.get("/groups", headers=auth_headers)
    assert _dates(db_session) == ["2027-01-15", "2027-02-15", "2027-02-22"]


@pytest.mark.parametrize("next_date", ["2027-01-10", "2027-01-15"])
def test_next_date_cannot_be_past_or_already_added(client, auth_headers, create, next_date):
    schedule = create()
    response = client.patch(
        f"/recurring/{schedule['id']}", json={"next_date": next_date}, headers=auth_headers
    )
    assert response.status_code == 400


def test_paused_time_is_skipped(client, auth_headers, create, clock, db_session):
    url = f"/recurring/{create()['id']}"
    client.post(f"{url}/pause", headers=auth_headers)
    clock("2027-04-20")
    client.get("/groups", headers=auth_headers)
    assert _dates(db_session) == ["2027-01-15"]
    resumed = client.post(f"{url}/resume", headers=auth_headers).json()
    assert (resumed["active"], resumed["next_date"]) == (True, "2027-05-15")


def test_resuming_the_same_day_does_not_add_it_again(client, auth_headers, create, db_session):
    url = f"/recurring/{create()['id']}"
    client.post(f"{url}/pause", headers=auth_headers)
    assert client.post(f"{url}/resume", headers=auth_headers).json()["next_date"] == "2027-02-15"
    assert _dates(db_session) == ["2027-01-15"]


def test_stopping_keeps_what_was_added(client, auth_headers, create, db_session):
    schedule = create()
    assert client.delete(f"/recurring/{schedule['id']}", headers=auth_headers).status_code == 200
    assert db_session.query(models.Expense).one().recurring_expense_id is None
    assert db_session.query(models.RecurringExpenseSplit).count() == 0


def test_it_pauses_when_somebody_leaves(client, auth_headers, create, flat, clock, db_session):
    schedule = create()
    client.delete(
        f"/groups/{flat['group'].id}/members/{flat['other'].id}", headers=auth_headers
    )
    clock("2027-02-15")
    [listed] = client.get("/recurring", headers=auth_headers).json()
    assert (listed["active"], listed["needs_attention"]) == (False, True)
    assert _dates(db_session) == ["2027-01-15"]
    assert client.post(
        f"/recurring/{schedule['id']}/resume", headers=auth_headers
    ).status_code == 400


def _with_guest(create, test_user, flat, **overrides):
    return create(splits=[
        {"user_id": test_user.id, "amount_owed": 100000},
        {"user_id": flat["guest"].id, "is_guest": True, "amount_owed": 100000},
    ], **overrides)


def test_a_removed_guest_is_not_replaced_by_the_next_one(
    client, auth_headers, create, test_user, flat, clock, db_session
):
    _with_guest(create, test_user, flat, payer_id=flat["guest"].id, payer_is_guest=True,
                date="2027-02-01")
    guests = f"/groups/{flat['group'].id}/guests"
    old_id = flat["guest"].id
    client.delete(f"{guests}/{old_id}", headers=auth_headers)
    # SQLite gives the new guest the old one's id.
    assert client.post(guests, json={"name": "New"}, headers=auth_headers).json()["id"] == old_id
    clock("2027-02-01")
    [listed] = client.get("/recurring", headers=auth_headers).json()
    assert listed["needs_attention"] is True
    assert listed["payer_name"] == "Someone who was removed"
    assert _dates(db_session) == []


def test_it_follows_a_guest_who_claims_their_seat(client, auth_headers, create, test_user, flat):
    _with_guest(create, test_user, flat, payer_id=flat["guest"].id, payer_is_guest=True)
    client.post(
        f"/groups/{flat['group'].id}/guests/{flat['guest'].id}/claim",
        headers=_headers(flat["other"]),
    )
    [listed] = client.get("/recurring", headers=auth_headers).json()
    assert listed["payer_name"] == "Robin"
    assert [(s["user_name"], s["is_guest"]) for s in listed["splits"]] == [
        ("Test User", False), ("Robin", False),
    ]


def test_it_follows_a_guest_who_claims_by_signing_up(client, auth_headers, create, test_user, flat, db_session):
    flat["group"].is_public = True
    flat["group"].share_link_id = "share-me"
    db_session.commit()
    _with_guest(create, test_user, flat)
    response = client.post("/register", json={
        "email": "lodger@example.com", "password": "correct-horse-9", "full_name": "Lou",
        "claim_guest_id": flat["guest"].id, "share_link_id": "share-me",
    })
    assert response.status_code == 200, response.text
    [listed] = client.get("/recurring", headers=auth_headers).json()
    assert [s["user_name"] for s in listed["splits"]] == ["Test User", "Lou"]


def test_a_guest_merged_onto_somebody_already_on_it_adds_up(client, auth_headers, create, test_user, flat):
    _with_guest(create, test_user, flat)
    client.post(
        f"/groups/{flat['group'].id}/guests/{flat['guest'].id}/merge",
        json={"user_id": test_user.id}, headers=auth_headers,
    )
    [listed] = client.get("/recurring", headers=auth_headers).json()
    assert [(s["user_name"], s["amount_owed"]) for s in listed["splits"]] == [("Test User", 200000)]


def test_deleting_the_group_stops_it(client, auth_headers, create, flat, db_session):
    create()
    client.delete(f"/groups/{flat['group'].id}", headers=auth_headers)
    assert db_session.query(models.RecurringExpense).count() == 0
    assert db_session.query(models.Expense).one().recurring_expense_id is None


def test_a_failing_schedule_never_breaks_the_request_or_the_others(
    client, auth_headers, create, clock, db_session, monkeypatch
):
    create(currency="EUR", description="Broken")
    create(description="Fine")
    clock("2027-02-15")

    def rate(day, currency):
        if currency == "EUR":
            raise RuntimeError("boom")
        return 1.0
    monkeypatch.setattr(recurring, "get_exchange_rate_for_expense", rate)
    assert client.get("/groups", headers=auth_headers).status_code == 200
    added = db_session.query(models.Expense).filter(models.Expense.date == "2027-02-15")
    assert [e.description for e in added] == ["Fine"]


def test_migration_adds_the_column_once(tmp_path):
    path = str(tmp_path / "db.sqlite3")
    conn = sqlite3.connect(path)
    conn.execute("CREATE TABLE expenses (id INTEGER PRIMARY KEY)")
    conn.execute("INSERT INTO expenses VALUES (1)")
    conn.commit()
    run_migration(path, dry_run=True)
    run_migration(path)
    run_migration(path)
    assert conn.execute("SELECT * FROM expenses").fetchall() == [(1, None)]
    conn.close()
