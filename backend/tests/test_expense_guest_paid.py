"""Ticking an ad-hoc guest off as having paid their part."""

import pytest

import models
from auth import create_access_token


@pytest.fixture
def bill(client, auth_headers, test_user):
    """(expense id, guest id) of a bill that is all Ana's."""
    created = client.post("/expenses", headers=auth_headers, json={
        "description": "Lunch", "amount": 1000, "currency": "USD",
        "date": "2026-01-01", "payer_id": test_user.id, "group_id": None,
        "split_type": "ITEMIZED",
        "splits": [{"user_id": test_user.id, "amount_owed": 0, "is_guest": False}],
        "expense_guests": [{"temp_id": "a", "name": "Ana"}],
        "items": [{
            "description": "Pasta", "price": 1000, "is_tax_tip": False,
            "assignments": [{"temp_guest_id": "a"}],
        }],
    })
    assert created.status_code == 200, created.text
    expense_id = created.json()["id"]
    expense = client.get(f"/expenses/{expense_id}", headers=auth_headers).json()
    return expense_id, expense["expense_guests"][0]["id"]


def set_paid(client, headers, expense_id, guest_id, paid=True):
    return client.patch(
        f"/expenses/{expense_id}/guests/{guest_id}/paid",
        json={"paid": paid}, headers=headers,
    )


def test_paid_can_be_ticked_and_unticked(client, auth_headers, bill):
    ticked = set_paid(client, auth_headers, *bill).json()
    assert ticked["paid"] is True
    assert ticked["paid_at"] is not None

    expense = client.get(f"/expenses/{bill[0]}", headers=auth_headers).json()
    assert expense["expense_guests"][0]["paid"] is True

    unticked = set_paid(client, auth_headers, *bill, paid=False).json()
    assert unticked["paid"] is False
    assert unticked["paid_at"] is None


def test_only_whoever_added_the_expense_can(client, db_session, bill):
    db_session.add(models.User(email="other@example.com", hashed_password="x"))
    db_session.commit()
    token = create_access_token(data={"sub": "other@example.com"})
    response = set_paid(client, {"Authorization": f"Bearer {token}"}, *bill)
    assert response.status_code == 403


def test_a_guest_from_no_such_bill_is_not_found(client, auth_headers, bill):
    expense_id, guest_id = bill
    assert set_paid(client, auth_headers, expense_id, guest_id + 1).status_code == 404
    assert set_paid(client, auth_headers, expense_id + 1, guest_id).status_code == 404
