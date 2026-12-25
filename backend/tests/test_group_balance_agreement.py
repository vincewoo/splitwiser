"""One group, one set of balances: the member view, the share link, and the
breakdown of who each person is settling for must all agree."""

from unittest.mock import patch

import pytest

import models


@pytest.fixture
def trip(client, auth_headers, test_user, db_session):
    """Test User paid €90, split three ways with Ana and the guest Bob. The euro
    was worth $2 that day, which is nothing like the current rate."""
    ana = models.User(email="ana@example.com", hashed_password="x", full_name=None)
    db_session.add(ana)
    db_session.commit()
    group = client.post(
        "/groups", json={"name": "Trip", "default_currency": "USD"}, headers=auth_headers
    ).json()["id"]
    client.post(f"/groups/{group}/members", json={"email": ana.email}, headers=auth_headers)
    bob = client.post(
        f"/groups/{group}/guests", json={"name": "Bob"}, headers=auth_headers
    ).json()["id"]
    with patch("utils.currency.fetch_historical_exchange_rate", return_value=2.0):
        created = client.post("/expenses", headers=auth_headers, json={
            "description": "Dinner", "amount": 9000, "currency": "EUR",
            "date": "2026-01-01", "payer_id": test_user.id, "group_id": group,
            "split_type": "EQUAL",
            "splits": [
                {"user_id": test_user.id, "amount_owed": 3000, "is_guest": False},
                {"user_id": ana.id, "amount_owed": 3000, "is_guest": False},
                {"user_id": bob, "amount_owed": 3000, "is_guest": True},
            ],
        })
    assert created.status_code == 200, created.text
    link = client.post(f"/groups/{group}/share", headers=auth_headers).json()["share_link_id"]
    return {"group": group, "me": test_user.id, "ana": ana.id, "bob": bob, "link": link}


@pytest.fixture
def manage(client, auth_headers, trip):
    def _manage(kind, source, manager, is_guest):
        res = client.post(
            f"/groups/{trip['group']}/{kind}/{source}/manage",
            json={"user_id": manager, "is_guest": is_guest}, headers=auth_headers,
        )
        assert res.status_code == 200, res.text
    return _manage


@pytest.fixture
def views(client, auth_headers, trip):
    """The same balances as a member and as a visitor, keyed by person."""
    def _views(convert_to=None):
        params = {"convert_to": convert_to} if convert_to else {}
        responses = (
            client.get(f"/groups/{trip['group']}/balances", params=params, headers=auth_headers),
            client.get(f"/groups/public/{trip['link']}/balances", params=params),
        )
        assert "ana@example.com" not in responses[1].text
        return [
            {(b["user_id"], b["is_guest"]): b for b in res.json()} for res in responses
        ]
    return _views


def amounts(view):
    return {key: (b["amount"], b["currency"]) for key, b in view.items()}


@pytest.mark.parametrize("convert_to,share,currency", [(None, 3000, "EUR"), ("USD", 6000, "USD")])
def test_two_people_settling_for_each_other_both_keep_their_balance(
    trip, manage, views, convert_to, share, currency
):
    manage("guests", trip["bob"], trip["ana"], False)
    manage("members", trip["ana"], trip["bob"], True)

    for view in views(convert_to):
        assert amounts(view) == {
            (trip["me"], False): (2 * share, currency),
            (trip["ana"], False): (-share, currency),
            (trip["bob"], True): (-share, currency),
        }
        # Nobody was folded into anybody, so nobody is listed as covered.
        assert all(b["managed_guests"] == [] for b in view.values())


def test_the_breakdown_uses_the_rate_stored_with_the_expense(trip, manage, views):
    manage("guests", trip["bob"], trip["ana"], False)

    for view in views("USD"):
        ana = view[(trip["ana"], False)]
        assert ana["amount"] == -12000
        assert ana["managed_guests"] == ["Bob (-$60.00)"]


def test_a_covered_member_uses_the_stored_rate_too(trip, manage, views):
    manage("members", trip["ana"], trip["bob"], True)

    member, visitor = views("USD")
    assert member[(trip["bob"], True)]["managed_guests"] == ["ana@example.com (-$60.00)"]
    assert visitor[(trip["bob"], True)]["managed_guests"] == ["a***@example.com (-$60.00)"]


def test_a_chain_breakdown_adds_up_to_the_balance(
    client, auth_headers, trip, manage, views
):
    """Bob is covered by Ana, who is covered by Cara: Ana's line under Cara
    includes Bob's share, so the breakdown accounts for the whole balance."""
    cara = client.post(
        f"/groups/{trip['group']}/guests", json={"name": "Cara"}, headers=auth_headers
    ).json()["id"]
    manage("guests", trip["bob"], trip["ana"], False)
    manage("members", trip["ana"], cara, True)

    for view in views("USD"):
        assert amounts(view) == {
            (trip["me"], False): (12000, "USD"), (cara, True): (-12000, "USD"),
        }
        (line,) = view[(cara, True)]["managed_guests"]
        assert line.endswith("(-$120.00)")
