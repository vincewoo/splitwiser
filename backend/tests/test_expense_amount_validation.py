"""
An expense must move some money.

A blank amount field in the expense form used to reach the API as 0 cents and
be stored as a $0.00 expense without a word. The form now refuses it, but the
API is the authority: an offline-queued save, a stale PWA bundle or any other
client must be refused here too.
"""
from datetime import date

import pytest


def _payload(user_id, group_id, amount, kind="expense"):
    return {
        "description": "Mystery",
        "amount": amount,
        "currency": "USD",
        "date": str(date.today()),
        "payer_id": user_id,
        "group_id": group_id,
        "split_type": "EQUAL",
        "splits": [{"user_id": user_id, "amount_owed": amount, "is_guest": False}],
        "kind": kind,
    }


@pytest.fixture
def group_id(client, auth_headers):
    resp = client.post("/groups/", headers=auth_headers, json={"name": "Flat", "default_currency": "USD"})
    return resp.json()["id"]


@pytest.mark.parametrize("amount", [0, -500])
@pytest.mark.parametrize("kind", ["expense", "settlement"])
def test_create_refuses_a_non_positive_amount(client, auth_headers, test_user, group_id, amount, kind):
    resp = client.post("/expenses/", headers=auth_headers, json=_payload(test_user.id, group_id, amount, kind))

    assert resp.status_code == 400
    assert resp.json()["detail"] == "Amount must be greater than zero"
    assert client.get(f"/groups/{group_id}/expenses", headers=auth_headers).json() == []


def test_income_keeps_its_own_message(client, auth_headers, test_user, group_id):
    resp = client.post("/expenses/", headers=auth_headers, json=_payload(test_user.id, group_id, 0, "income"))

    assert resp.status_code == 400
    assert resp.json()["detail"] == "Money received must have a positive amount"


def test_update_refuses_clearing_the_amount(client, auth_headers, test_user, group_id):
    created = client.post("/expenses/", headers=auth_headers, json=_payload(test_user.id, group_id, 2000))
    assert created.status_code == 200
    expense_id = created.json()["id"]

    resp = client.put(f"/expenses/{expense_id}", headers=auth_headers, json=_payload(test_user.id, group_id, 0))

    assert resp.status_code == 400
    assert client.get(f"/expenses/{expense_id}", headers=auth_headers).json()["amount"] == 2000


def test_a_positive_amount_is_still_accepted(client, auth_headers, test_user, group_id):
    resp = client.post("/expenses/", headers=auth_headers, json=_payload(test_user.id, group_id, 1))

    assert resp.status_code == 200
