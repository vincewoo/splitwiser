"""What a share link shows, held against what a member sees."""

from unittest.mock import patch

import pytest

import models
from auth import create_access_token


@pytest.fixture
def trip(client, auth_headers, test_user, db_session):
    """
    Ana covers the guest Bob. Test User paid for an itemized dinner in euros:
    Ana's fish (€20), Bob's steak (€30), and €5 of tax.
    """
    ana = models.User(email="ana@example.com", hashed_password="x", full_name="Ana")
    db_session.add(ana)
    db_session.commit()
    group = client.post(
        "/groups", json={"name": "Trip", "default_currency": "USD"}, headers=auth_headers
    ).json()["id"]
    client.post(
        f"/groups/{group}/members", json={"email": ana.email}, headers=auth_headers
    )
    bob = client.post(
        f"/groups/{group}/guests", json={"name": "Bob"}, headers=auth_headers
    ).json()["id"]
    managed = client.post(
        f"/groups/{group}/guests/{bob}/manage", json={"user_id": ana.id},
        headers=auth_headers,
    )
    assert managed.status_code == 200, managed.text

    with patch("utils.currency.fetch_historical_exchange_rate", return_value=2.0):
        created = client.post("/expenses", headers=auth_headers, json={
            "description": "Dinner", "amount": 5500, "currency": "EUR",
            "date": "2026-01-01", "payer_id": test_user.id, "group_id": group,
            "split_type": "ITEMIZED",
            "splits": [{"user_id": test_user.id, "amount_owed": 0, "is_guest": False}],
            "items": [
                {"description": "Fish", "price": 2000, "is_tax_tip": False,
                 "assignments": [{"user_id": ana.id, "is_guest": False}]},
                {"description": "Steak", "price": 3000, "is_tax_tip": False,
                 "assignments": [{"user_id": bob, "is_guest": True}]},
                {"description": "Tax", "price": 500, "is_tax_tip": True,
                 "assignments": []},
            ],
        })
    assert created.status_code == 200, created.text
    link = client.post(f"/groups/{group}/share", headers=auth_headers).json()
    return {
        "group": group, "ana": ana, "bob": bob, "me": test_user.id,
        "expense": created.json()["id"], "link": link["share_link_id"],
    }


def amounts(balances):
    return {(b["user_id"], b["is_guest"], b["currency"]): b["amount"] for b in balances}


def test_a_visitor_and_a_member_see_the_same_balances(client, auth_headers, trip):
    member = client.get(f"/groups/{trip['group']}/balances", headers=auth_headers).json()
    visitor = client.get(f"/groups/public/{trip['link']}/balances").json()

    # Bob's €33 is folded into Ana's €22.
    assert amounts(member) == {
        (trip["me"], False, "EUR"): 5500, (trip["ana"].id, False, "EUR"): -5500,
    }
    assert amounts(visitor) == amounts(member)


def test_converted_balances_say_who_is_being_covered(client, auth_headers, trip):
    """The breakdown is converted at today's rate, so only its shape is pinned."""
    balances = client.get(
        f"/groups/{trip['group']}/balances?convert_to=USD", headers=auth_headers
    ).json()

    # At the rate stored with the expense: €55 is $110.
    assert amounts(balances) == {
        (trip["me"], False, "USD"): 11000, (trip["ana"].id, False, "USD"): -11000,
    }
    ana = next(b for b in balances if b["user_id"] == trip["ana"].id)
    assert len(ana["managed_guests"]) == 1
    assert ana["managed_guests"][0].startswith("Bob (")


def test_a_member_covered_by_a_guest_is_folded_in_the_same_way(
    client, auth_headers, trip
):
    base = f"/groups/{trip['group']}"
    client.delete(f"{base}/guests/{trip['bob']}/manage", headers=auth_headers)
    client.post(
        f"{base}/members/{trip['ana'].id}/manage",
        json={"user_id": trip["bob"], "is_guest": True}, headers=auth_headers,
    )

    balances = client.get(
        f"{base}/balances?convert_to=USD", headers=auth_headers
    ).json()

    assert amounts(balances) == {
        (trip["me"], False, "USD"): 11000, (trip["bob"], True, "USD"): -11000,
    }
    bob = next(b for b in balances if b["is_guest"])
    assert bob["managed_guests"][0].startswith("Ana (")


def test_a_visitor_can_read_an_itemized_expense(client, trip):
    expense = client.get(
        f"/groups/public/{trip['link']}/expenses/{trip['expense']}"
    ).json()

    assert {
        i["description"]: [a["user_name"] for a in i["assignments"]]
        for i in expense["items"]
    } == {"Fish": ["Ana"], "Steak": ["Bob"], "Tax": []}
    assert {
        s["user_name"]: s["amount_owed"] for s in expense["splits"] if s["amount_owed"]
    } == {"Ana": 2200, "Bob": 3300}


def test_a_visitor_never_sees_an_email_address(client, trip):
    base = f"/groups/public/{trip['link']}"
    for path in ("", "/expenses", "/balances", f"/expenses/{trip['expense']}"):
        response = client.get(base + path)
        assert response.status_code == 200
        assert "@example.com" not in response.text


def test_a_link_does_not_open_another_groups_expense(
    client, auth_headers, test_user, trip
):
    private = client.post("/expenses", headers=auth_headers, json={
        "description": "Private", "amount": 100, "currency": "USD",
        "date": "2026-01-01", "payer_id": test_user.id, "group_id": None,
        "split_type": "EQUAL",
        "splits": [{"user_id": test_user.id, "amount_owed": 100, "is_guest": False}],
    }).json()["id"]
    assert client.get(
        f"/groups/public/{trip['link']}/expenses/{private}"
    ).status_code == 404


def test_joining_from_the_link_makes_you_a_member(client, trip, db_session):
    db_session.add(models.User(email="new@example.com", hashed_password="x"))
    db_session.commit()
    headers = {
        "Authorization": f"Bearer {create_access_token(data={'sub': 'new@example.com'})}"
    }
    assert client.get(f"/groups/{trip['group']}", headers=headers).status_code == 403

    joined = client.post(f"/groups/public/{trip['link']}/join", headers=headers)

    assert joined.json()["group_id"] == trip["group"]
    assert client.get(f"/groups/{trip['group']}", headers=headers).status_code == 200
