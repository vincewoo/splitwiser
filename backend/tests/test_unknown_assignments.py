"""
`has_unknown_assignments` on a group's expense list.

An itemized expense can be saved with a line nobody had: its cost stays with
the payer. The form now asks before saving one, and the group's list flags it
afterwards from this field, so it must be true exactly when a non-tax/tip line
has no assignment.
"""
from datetime import date

import models
from auth import get_password_hash


def _itemized(user_id, group_id, description, items, amount):
    return {
        "description": description,
        "amount": amount,
        "currency": "USD",
        "date": str(date.today()),
        "payer_id": user_id,
        "group_id": group_id,
        "split_type": "ITEMIZED",
        "splits": [{"user_id": user_id, "amount_owed": amount, "is_guest": False}],
        "items": items,
    }


def _line(description, price, user_id=None, is_tax_tip=False):
    return {
        "description": description,
        "price": price,
        "is_tax_tip": is_tax_tip,
        "assignments": [] if user_id is None else [{"user_id": user_id, "is_guest": False}],
    }


def test_flags_only_expenses_with_a_line_nobody_had(client, auth_headers, test_user):
    group_id = client.post(
        "/groups/", headers=auth_headers, json={"name": "Flat", "default_currency": "USD"},
    ).json()["id"]
    me = test_user.id

    for payload in (
        _itemized(me, group_id, "Bar", [_line("Nachos", 1200), _line("Beer", 800, me)], 2000),
        # Tax and tip carry no assignments of their own; they never count.
        _itemized(me, group_id, "Diner", [_line("Burger", 1500, me), _line("Tax", 150, is_tax_tip=True)], 1650),
    ):
        assert client.post("/expenses/", headers=auth_headers, json=payload).status_code == 200
    equal = {
        "description": "Rent", "amount": 1000, "currency": "USD", "date": str(date.today()),
        "payer_id": me, "group_id": group_id, "split_type": "EQUAL",
        "splits": [{"user_id": me, "amount_owed": 1000, "is_guest": False}],
    }
    assert client.post("/expenses/", headers=auth_headers, json=equal).status_code == 200

    listed = client.get(f"/groups/{group_id}/expenses", headers=auth_headers).json()
    flags = {e["description"]: e["has_unknown_assignments"] for e in listed}
    assert flags == {"Bar": True, "Diner": False, "Rent": False}


def test_activity_feed_and_person_page_carry_the_flag(client, auth_headers, test_user, db_session):
    friend = models.User(email="carol@example.com", hashed_password=get_password_hash("pw"), full_name="Carol")
    db_session.add(friend)
    db_session.commit()
    client.post("/friends/", headers=auth_headers, json={"email": friend.email})
    me = test_user.id

    def direct(description, items, amount):
        payload = _itemized(me, None, description, items, amount)
        payload["splits"] = [
            {"user_id": me, "amount_owed": amount // 2, "is_guest": False},
            {"user_id": friend.id, "amount_owed": amount - amount // 2, "is_guest": False},
        ]
        assert client.post("/expenses/", headers=auth_headers, json=payload).status_code == 200

    direct("Bar", [_line("Nachos", 1200), _line("Beer", 800, friend.id)], 2000)
    direct("Diner", [_line("Burger", 1500, me), _line("Salad", 1000, friend.id), _line("Tip", 300, is_tax_tip=True)], 2800)

    feed = client.get("/expenses", headers=auth_headers).json()
    assert {e["description"]: e["has_unknown_assignments"] for e in feed} == {"Bar": True, "Diner": False}

    person = client.get(f"/friends/{friend.id}/expenses", headers=auth_headers).json()
    assert {e["description"]: e["has_unknown_assignments"] for e in person} == {"Bar": True, "Diner": False}
