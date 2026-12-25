"""Editing and deleting a group: who may, and what survives."""

from datetime import date

import pytest

import models
from auth import create_access_token, get_password_hash


@pytest.fixture
def other(db_session):
    user = models.User(
        email="other@example.com",
        hashed_password=get_password_hash("password123"),
        full_name="Other Person",
    )
    db_session.add(user)
    db_session.commit()
    return user


def headers_for(user):
    return {"Authorization": f"Bearer {create_access_token(data={'sub': user.email})}"}


def make_group(client, headers, name="Trip"):
    response = client.post(
        "/groups", json={"name": name, "default_currency": "USD"}, headers=headers
    )
    assert response.status_code == 200, response.text
    return response.json()["id"]


def add_guest(client, headers, group_id, name="Bob"):
    response = client.post(
        f"/groups/{group_id}/guests", json={"name": name}, headers=headers
    )
    assert response.status_code == 200, response.text
    return response.json()["id"]


def test_the_next_group_does_not_inherit_the_deleted_groups_guests(
    client, auth_headers, other
):
    old_id = make_group(client, auth_headers)
    add_guest(client, auth_headers, old_id)
    assert client.delete(f"/groups/{old_id}", headers=auth_headers).status_code == 200

    new_id = make_group(client, headers_for(other), "Somebody else's group")

    assert new_id == old_id, "the premise: SQLite reuses the freed id"
    group = client.get(f"/groups/{new_id}", headers=headers_for(other)).json()
    assert group["guests"] == []


def test_a_surviving_expense_still_names_the_deleted_groups_guest(
    client, auth_headers, test_user
):
    group_id = make_group(client, auth_headers)
    guest_id = add_guest(client, auth_headers, group_id)
    created = client.post(
        "/expenses",
        headers=auth_headers,
        json={
            "description": "Cabin",
            "amount": 2000,
            "currency": "USD",
            "date": str(date.today()),
            "payer_id": test_user.id,
            "group_id": group_id,
            "split_type": "EQUAL",
            "splits": [
                {"user_id": test_user.id, "amount_owed": 1000, "is_guest": False},
                {"user_id": guest_id, "amount_owed": 1000, "is_guest": True},
            ],
        },
    )
    assert created.status_code == 200, created.text

    client.delete(f"/groups/{group_id}", headers=auth_headers)

    expense = client.get(f"/expenses/{created.json()['id']}", headers=auth_headers).json()
    assert expense["group_id"] is None
    assert {s["user_name"] for s in expense["splits"]} == {"Test User", "Bob"}
    # The money is still owed to the person who paid.
    payer_split = next(s for s in expense["splits"] if s["user_name"] == "Test User")
    assert payer_split["amount_owed"] == 1000


@pytest.fixture
def group_with_member(client, auth_headers, other):
    group_id = make_group(client, auth_headers)
    client.post(
        f"/groups/{group_id}/members", json={"email": other.email}, headers=auth_headers
    )
    return group_id


def test_the_owner_can_edit_the_group(client, auth_headers, group_with_member):
    changes = {"name": "Ski trip", "default_currency": "EUR", "icon": "🎿"}
    response = client.put(
        f"/groups/{group_with_member}", json=changes, headers=auth_headers
    )
    assert response.status_code == 200
    group = client.get(f"/groups/{group_with_member}", headers=auth_headers).json()
    assert {key: group[key] for key in changes} == changes


def test_a_member_who_is_not_the_owner_can_neither_edit_nor_delete(
    client, auth_headers, other, group_with_member
):
    url = f"/groups/{group_with_member}"
    edit = client.put(
        url, json={"name": "Mine now", "default_currency": "USD"},
        headers=headers_for(other),
    )
    assert edit.status_code == 403
    assert client.delete(url, headers=headers_for(other)).status_code == 403
    assert client.get(url, headers=auth_headers).json()["name"] == "Trip"


def test_deleting_removes_the_group_for_everyone_but_not_what_they_owe(
    client, auth_headers, test_user, other, group_with_member
):
    client.post("/expenses", headers=auth_headers, json={
        "description": "Cabin", "amount": 2000, "currency": "USD",
        "date": str(date.today()), "payer_id": test_user.id,
        "group_id": group_with_member, "split_type": "EQUAL",
        "splits": [
            {"user_id": test_user.id, "amount_owed": 1000, "is_guest": False},
            {"user_id": other.id, "amount_owed": 1000, "is_guest": False},
        ],
    })
    client.delete(f"/groups/{group_with_member}", headers=auth_headers)

    assert client.get("/groups", headers=headers_for(other)).json() == []
    assert client.get(
        f"/groups/{group_with_member}", headers=auth_headers
    ).status_code == 404
    balances = client.get("/balances", headers=headers_for(other)).json()["balances"]
    assert [(b["user_id"], b["amount"]) for b in balances] == [(test_user.id, -1000)]


def test_deleting_kills_the_share_link(client, auth_headers, group_with_member):
    link = client.post(
        f"/groups/{group_with_member}/share", headers=auth_headers
    ).json()["share_link_id"]
    client.delete(f"/groups/{group_with_member}", headers=auth_headers)
    assert client.get(f"/groups/public/{link}").status_code == 404
