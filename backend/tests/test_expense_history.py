"""
Expense history and restoring deleted expenses.

Any member of a group can change or delete its expenses, so each change has to
say who made it, and a delete has to be possible to take back.
"""

import os
from datetime import date

import pytest
from sqlalchemy import text

import models
from auth import create_access_token, get_password_hash
from main import RECEIPT_DIR
from utils.expense_history import record_event


def auth_headers_for(user):
    return {"Authorization": f"Bearer {create_access_token(data={'sub': user.email})}"}


def make_user(db, email, name):
    user = models.User(email=email, full_name=name, hashed_password=get_password_hash("password123"), is_active=True)
    db.add(user)
    db.commit()
    return user


@pytest.fixture
def ann(db_session):
    return make_user(db_session, "ann@example.com", "Ann")


@pytest.fixture
def bob(db_session):
    return make_user(db_session, "bob@example.com", "Bob")


@pytest.fixture
def cat(db_session):
    return make_user(db_session, "cat@example.com", "Cat")


@pytest.fixture
def group(client, ann, bob):
    created = client.post("/groups", headers=auth_headers_for(ann), json={"name": "Flat"}).json()
    client.post(f"/groups/{created['id']}/members", headers=auth_headers_for(ann), json={"email": bob.email})
    return created


def body(payer, others, amount=3000, group_id=None, **overrides):
    people = [payer, *others]
    share = amount // len(people)
    return {
        "description": "Pizza",
        "amount": share * len(people),
        "currency": "USD",
        "date": str(date.today()),
        "payer_id": payer.id,
        "group_id": group_id,
        "split_type": "EQUAL",
        "splits": [{"user_id": p.id, "amount_owed": share, "is_guest": False} for p in people],
        **overrides,
    }


def create(client, user, payload):
    response = client.post("/expenses", headers=auth_headers_for(user), json=payload)
    assert response.status_code == 200, response.text
    return response.json()["id"]


def ok(response):
    assert response.status_code == 200, response.text
    return response.json()


def history(client, user, expense_id):
    return ok(client.get(f"/expenses/{expense_id}/history", headers=auth_headers_for(user)))


class TestHistory:
    def test_each_action_names_who_did_it_newest_first(self, client, ann, bob, group):
        expense_id = create(client, ann, body(ann, [bob], group_id=group["id"]))
        ok(client.put(f"/expenses/{expense_id}", headers=auth_headers_for(bob),
                      json=body(ann, [bob], amount=5000)))
        ok(client.delete(f"/expenses/{expense_id}", headers=auth_headers_for(bob)))
        ok(client.post(f"/expenses/{expense_id}/restore", headers=auth_headers_for(ann)))

        events = history(client, ann, expense_id)
        assert [(e["action"], e["actor_name"]) for e in events] == [
            ("restored", "Ann"), ("deleted", "Bob"), ("updated", "Bob"), ("created", "Ann"),
        ]
        # Marked as UTC, or a browser would read it as local time.
        assert all(e["created_at"].endswith("Z") for e in events)

    def test_an_edit_records_what_it_changed_and_nothing_else(self, client, ann, bob, group):
        expense_id = create(client, ann, body(ann, [bob], group_id=group["id"]))
        ok(client.put(f"/expenses/{expense_id}", headers=auth_headers_for(bob),
                      json=body(ann, [bob], amount=5000, description="Pizza night")))

        def usd(cents):
            return {"cents": cents, "currency": "USD"}

        assert history(client, ann, expense_id)[0]["changes"] == [
            {"field": "description", "name": None, "user_id": None, "before": "Pizza", "after": "Pizza night"},
            {"field": "amount", "name": None, "user_id": None, "before": usd(3000), "after": usd(5000)},
            {"field": "share", "name": "Ann", "user_id": ann.id, "before": usd(1500), "after": usd(2500)},
            {"field": "share", "name": "Bob", "user_id": bob.id, "before": usd(1500), "after": usd(2500)},
        ]

    def test_saving_without_a_change_adds_no_entry(self, client, ann, bob, group):
        expense_id = create(client, ann, body(ann, [bob], group_id=group["id"]))
        ok(client.put(f"/expenses/{expense_id}", headers=auth_headers_for(bob), json=body(ann, [bob])))
        assert [e["action"] for e in history(client, ann, expense_id)] == ["created"]

    def test_itemized_edits_say_which_line_changed(self, client, ann, bob, group):
        def items(beer_price, fries_for):
            return [
                {"description": "Beer", "price": 1000, "is_tax_tip": False,
                 "assignments": [{"user_id": ann.id, "is_guest": False}]},
                {"description": "Beer", "price": beer_price, "is_tax_tip": False,
                 "assignments": [{"user_id": bob.id, "is_guest": False}]},
                {"description": "Fries", "price": 600, "is_tax_tip": False,
                 "assignments": [{"user_id": p.id, "is_guest": False} for p in fries_for]},
            ]

        def payload(*args):
            lines = items(*args)
            return body(ann, [bob], group_id=group["id"], split_type="ITEMIZED", items=lines,
                        amount=sum(i["price"] for i in lines))

        expense_id = create(client, ann, payload(1000, [ann, bob]))
        ok(client.put(f"/expenses/{expense_id}", headers=auth_headers_for(ann), json=payload(1200, [bob])))

        changes = history(client, ann, expense_id)[0]["changes"]
        lines = [(c["field"], c["name"], c["before"], c["after"]) for c in changes if c["field"].startswith("item")]
        # Only the second beer moved, though every line got a new id.
        assert lines == [
            ("item", "Beer", {"cents": 1000, "currency": "USD"}, {"cents": 1200, "currency": "USD"}),
            ("item_people", "Fries", "Ann, Bob", "Bob"),
        ]

    def test_an_expense_from_before_history_still_says_who_added_it(self, client, db_session, ann, bob, group):
        expense_id = create(client, ann, body(ann, [bob], group_id=group["id"]))
        db_session.query(models.ExpenseEvent).delete()
        db_session.commit()

        assert history(client, bob, expense_id) == [{
            "action": "created", "actor_id": ann.id, "actor_name": "Ann", "created_at": None, "changes": [],
        }]

    def test_a_closed_tab_starts_a_history(self, client, ann):
        headers = auth_headers_for(ann)
        tab = client.post("/tabs", headers=headers, json={
            "name": "Bar Sol", "currency": "USD", "tax": 0, "tip": 0, "total": 1400,
            "items": [{"description": "Negroni", "price": 1400}],
        }).json()
        expense_id = ok(client.post(f"/tabs/{tab['id']}/close", headers=headers, json={}))["expense_id"]
        events = history(client, ann, expense_id)
        assert [e["action"] for e in events] == ["created"]
        assert events[0]["created_at"] is not None

    def test_only_people_on_it_can_read_it(self, client, ann, bob, cat, group):
        expense_id = create(client, ann, body(ann, [bob], group_id=group["id"]))
        for path in (f"/expenses/{expense_id}/history", f"/expenses/deleted?group_id={group['id']}"):
            assert client.get(path, headers=auth_headers_for(cat)).status_code == 403
        assert client.get("/expenses/999/history", headers=auth_headers_for(ann)).status_code == 404

    def test_an_event_waits_for_the_callers_commit(self, client, db_session, ann, bob, group):
        expense_id = create(client, ann, body(ann, [bob], group_id=group["id"]))
        expense = db_session.query(models.Expense).filter(models.Expense.id == expense_id).one()
        record_event(db_session, expense, ann.id, "deleted")
        db_session.rollback()
        assert len(history(client, ann, expense_id)) == 1


class TestDeletedExpensesAreHidden:
    def test_from_every_place_that_counts_or_lists_them(self, client, ann, bob, group):
        """Each of these loads expenses its own way."""
        headers, gid = auth_headers_for(ann), group["id"]
        ok(client.post("/friends", headers=headers, json={"email": bob.email}))
        share = ok(client.post(f"/groups/{gid}/share", headers=headers))["share_link_id"]
        ids = [
            create(client, ann, body(ann, [bob], group_id=gid)),
            create(client, ann, body(ann, [bob])),
        ]

        def snapshot():
            group_row = next(g for g in ok(client.get("/groups", headers=headers)) if g["id"] == gid)
            sheet = client.get(f"/groups/{gid}/balance_sheet.csv", headers=headers).text
            return {
                "feed": ok(client.get("/expenses", headers=headers)),
                "group": ok(client.get(f"/groups/{gid}/expenses", headers=headers)),
                "group balances": [b["amount"] for b in ok(client.get(f"/groups/{gid}/balances", headers=headers))
                                   if b["amount"]],
                "balances": ok(client.get("/balances", headers=headers))["balances"],
                "plan": ok(client.get(f"/simplify_debts/{gid}", headers=headers))["transactions"],
                "friend": ok(client.get(f"/friends/{bob.id}/expenses", headers=headers)),
                "friend balance": [b for b in ok(client.get(f"/friends/{bob.id}/balance", headers=headers))
                                   if b["amount"]],
                "public": ok(client.get(f"/groups/public/{share}/expenses")),
                "public balances": [b["amount"] for b in ok(client.get(f"/groups/public/{share}/balances"))
                                    if b["amount"]],
                "summary": ok(client.get(f"/groups/{gid}/summary", headers=headers))["group_total"],
                "latest": group_row["latest_expense_id"],
                "sheet": "Pizza" in sheet,
            }

        before = snapshot()
        assert all(before.values()), before

        for expense_id in ids:
            ok(client.delete(f"/expenses/{expense_id}", headers=headers))
        assert not any(snapshot().values()), snapshot()
        for expense_id in ids:
            assert client.get(f"/expenses/{expense_id}", headers=headers).status_code == 404
            assert client.delete(f"/expenses/{expense_id}", headers=headers).status_code == 404
        assert client.put(f"/expenses/{ids[0]}", headers=headers, json=body(ann, [bob])).status_code == 404
        assert client.get(f"/groups/public/{share}/expenses/{ids[0]}").status_code == 404

        for expense_id in ids:
            ok(client.post(f"/expenses/{expense_id}/restore", headers=headers))
        after = snapshot()
        assert after == before


class TestRestore:
    def test_brings_back_items_guests_and_receipt(self, client, ann):
        headers = auth_headers_for(ann)
        payload = body(ann, [], amount=2000, split_type="ITEMIZED", receipt_image_path="/static/receipts/r.jpg",
                       expense_guests=[{"temp_id": "t1", "name": "Dana"}],
                       items=[{"description": "Soup", "price": 2000, "is_tax_tip": False,
                               "assignments": [{"temp_guest_id": "t1", "is_guest": False}]}])
        expense_id = create(client, ann, payload)
        before = ok(client.get(f"/expenses/{expense_id}", headers=headers))
        ok(client.delete(f"/expenses/{expense_id}", headers=headers))
        ok(client.post(f"/expenses/{expense_id}/restore", headers=headers))
        assert ok(client.get(f"/expenses/{expense_id}", headers=headers)) == before

    def test_a_deleted_expenses_receipt_file_is_kept(self, client, ann):
        path = os.path.join(RECEIPT_DIR, "history-test-receipt.jpg")
        with open(path, "wb") as f:
            f.write(b"receipt")
        try:
            expense_id = create(client, ann, body(
                ann, [], receipt_image_path="/static/receipts/history-test-receipt.jpg"))
            ok(client.delete(f"/expenses/{expense_id}", headers=auth_headers_for(ann)))
            assert os.path.exists(path)
        finally:
            os.remove(path)

    def test_any_group_member_can_restore_and_outsiders_cannot(self, client, ann, bob, cat, group):
        expense_id = create(client, ann, body(ann, [bob], group_id=group["id"]))
        ok(client.delete(f"/expenses/{expense_id}", headers=auth_headers_for(ann)))
        url = f"/expenses/{expense_id}/restore"
        assert client.post(url, headers=auth_headers_for(cat)).status_code == 403
        listed = ok(client.get(f"/expenses/deleted?group_id={group['id']}", headers=auth_headers_for(bob)))
        assert [(e["id"], e["deleted_by_name"], e["can_restore"]) for e in listed] == [(expense_id, "Ann", True)]
        ok(client.post(url, headers=auth_headers_for(bob)))
        assert client.post(url, headers=auth_headers_for(bob)).status_code == 409
        assert ok(client.get(f"/expenses/deleted?group_id={group['id']}", headers=auth_headers_for(bob))) == []

    def test_a_direct_expense_is_shown_to_both_but_restored_by_its_creator(self, client, ann, bob, cat):
        ok(client.post("/friends", headers=auth_headers_for(ann), json={"email": bob.email}))
        expense_id = create(client, ann, body(ann, [bob]))
        ok(client.delete(f"/expenses/{expense_id}", headers=auth_headers_for(ann)))

        def listed(user):
            return [(e["id"], e["can_restore"])
                    for e in ok(client.get("/expenses/deleted", headers=auth_headers_for(user)))]

        assert listed(ann) == [(expense_id, True)]
        assert listed(bob) == [(expense_id, False)]
        assert listed(cat) == []
        assert history(client, bob, expense_id)[0]["action"] == "deleted"
        assert client.post(f"/expenses/{expense_id}/restore", headers=auth_headers_for(bob)).status_code == 403

    def test_after_the_group_is_deleted_it_comes_back_with_no_group(self, client, ann, bob, group):
        expense_id = create(client, ann, body(ann, [bob], group_id=group["id"]))
        ok(client.delete(f"/expenses/{expense_id}", headers=auth_headers_for(ann)))
        ok(client.delete(f"/groups/{group['id']}", headers=auth_headers_for(ann)))
        # SQLite gives the next group the same id; it must not find this in it.
        again = ok(client.post("/groups", headers=auth_headers_for(bob), json={"name": "New"}))
        assert again["id"] == group["id"]
        assert ok(client.get(f"/expenses/deleted?group_id={again['id']}", headers=auth_headers_for(bob))) == []

        restored = ok(client.post(f"/expenses/{expense_id}/restore", headers=auth_headers_for(ann)))
        assert restored["group_id"] is None


class TestGuests:
    @pytest.fixture
    def gus(self, client, ann, group):
        return ok(client.post(f"/groups/{group['id']}/guests", headers=auth_headers_for(ann), json={"name": "Gus"}))

    def _expenses(self, client, ann, gus, group):
        """One Gus paid for, and one Ann paid for with Gus on it."""
        splits = [{"user_id": ann.id, "amount_owed": 1500, "is_guest": False},
                  {"user_id": gus["id"], "amount_owed": 1500, "is_guest": True}]
        paid = create(client, ann, body(ann, [], group_id=group["id"], splits=splits,
                                        payer_id=gus["id"], payer_is_guest=True, description="Gus paid"))
        shared = create(client, ann, body(ann, [], group_id=group["id"], splits=splits, description="Ann paid"))
        return paid, shared

    def test_removing_a_guest_is_recorded_and_can_be_undone(self, client, ann, bob, gus, group):
        paid, shared = self._expenses(client, ann, gus, group)
        headers = auth_headers_for(bob)
        ok(client.delete(f"/groups/{group['id']}/guests/{gus['id']}", headers=headers))

        assert [e["description"] for e in ok(client.get(f"/groups/{group['id']}/expenses", headers=headers))] == [
            "Ann paid"]
        assert ok(client.get(f"/groups/{group['id']}", headers=headers))["guests"] == []
        latest = history(client, ann, shared)[0]
        assert (latest["action"], latest["actor_name"]) == ("updated", "Bob")
        assert [(c["field"], c["name"], c["after"]) for c in latest["changes"]] == [("share", "Gus", None)]

        ok(client.post(f"/expenses/{paid}/restore", headers=headers))
        # Back with its payer, who the balances now owe again.
        assert [g["name"] for g in ok(client.get(f"/groups/{group['id']}", headers=headers))["guests"]] == ["Gus"]
        balances = ok(client.get(f"/groups/{group['id']}/balances", headers=headers))
        assert {b["full_name"]: b["amount"] for b in balances if b["amount"]} == {"Gus": 1500, "Ann": -1500}

    def test_removing_a_guest_unlinks_whoever_they_settled_for(self, client, ann, bob, gus, group):
        headers = auth_headers_for(ann)
        kid = ok(client.post(f"/groups/{group['id']}/guests", headers=headers, json={"name": "Kid"}))
        ok(client.post(f"/groups/{group['id']}/guests/{kid['id']}/manage", headers=headers,
                       json={"user_id": gus["id"], "is_guest": True}))
        ok(client.delete(f"/groups/{group['id']}/guests/{gus['id']}", headers=headers))
        guests = ok(client.get(f"/groups/{group['id']}", headers=headers))["guests"]
        assert [(g["name"], g["managed_by_id"]) for g in guests] == [("Kid", None)]

    def test_a_guest_claimed_meanwhile_is_the_account_on_restore(self, client, ann, bob, gus, group):
        paid, _ = self._expenses(client, ann, gus, group)
        ok(client.delete(f"/expenses/{paid}", headers=auth_headers_for(ann)))
        ok(client.post(f"/groups/{group['id']}/guests/{gus['id']}/claim", headers=auth_headers_for(bob)))
        ok(client.post(f"/expenses/{paid}/restore", headers=auth_headers_for(ann)))

        expense = ok(client.get(f"/expenses/{paid}", headers=auth_headers_for(ann)))
        assert (expense["payer_id"], expense["payer_is_guest"]) == (bob.id, False)
        assert {s["user_name"] for s in expense["splits"]} == {"Ann", "Bob"}


def test_opting_in_is_the_only_way_to_load_a_deleted_expense(client, db_session, ann):
    expense_id = create(client, ann, body(ann, []))
    ok(client.delete(f"/expenses/{expense_id}", headers=auth_headers_for(ann)))

    query = db_session.query(models.Expense).filter(models.Expense.id == expense_id)
    assert query.first() is None
    assert query.count() == 0
    assert db_session.query(models.Expense.id).filter(models.Expense.id == expense_id).scalar() is None
    assert query.execution_options(include_deleted=True).first() is not None
    assert db_session.execute(text("SELECT COUNT(*) FROM expenses")).scalar() == 1
