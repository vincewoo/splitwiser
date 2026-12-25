"""One address is one account, however it was capitalised."""

from unittest.mock import AsyncMock, patch

import pytest

import models
from auth import create_access_token, get_password_hash

PASSWORD = "password123"


def register(client, email):
    return client.post(
        "/register", json={"email": email, "password": PASSWORD, "full_name": "Ana"}
    )


def login(client, email, password=PASSWORD):
    return client.post("/token", data={"username": email, "password": password})


def me(client, session):
    return client.get(
        "/users/me", headers={"Authorization": f"Bearer {session['access_token']}"}
    ).json()


def test_registering_again_with_other_capitals_is_refused(client, test_user):
    response = register(client, "Test@Example.com")
    assert response.status_code == 400
    assert response.json()["detail"] == "Email already registered"


def test_an_account_opened_with_capitals_works_straight_away_and_from_any_spelling(client):
    session = register(client, "Ana@Example.com").json()
    assert me(client, session)["email"] == "ana@example.com"
    assert login(client, "ANA@example.com").status_code == 200


def test_google_links_the_account_rather_than_opening_a_second(
    client, test_user, db_session
):
    info = {
        "google_id": "g", "email": "Test@Example.com", "email_verified": True,
        "name": "Test", "picture": None,
    }
    with patch("routers.oauth.verify_google_token", return_value=info):
        response = client.post("/auth/google/authenticate", json={"id_token": "stub"})
    assert response.json()["account_linked"] is True
    assert db_session.query(models.User).count() == 1


def test_adding_a_friend_finds_them_by_any_spelling(client, test_user, auth_headers):
    register(client, "ana@example.com")
    response = client.post(
        "/friends", json={"email": "Ana@Example.com"}, headers=auth_headers
    )
    assert response.status_code == 200


def test_password_reset_finds_the_account(client, test_user):
    with patch("routers.password_recovery.is_email_configured", return_value=True), \
         patch("routers.password_recovery.send_password_reset_email",
               new_callable=AsyncMock) as send:
        client.post("/auth/forgot-password", json={"email": "TEST@example.com"})
    assert send.await_args.kwargs["user_email"] == test_user.email


def test_changing_to_somebody_elses_address_is_refused(client, test_user, auth_headers):
    register(client, "ana@example.com")
    with patch("routers.profile.is_email_configured", return_value=True):
        response = client.put(
            "/users/me/profile", json={"email": "Ana@Example.com"}, headers=auth_headers
        )
    assert response.status_code == 400
    assert response.json()["detail"] == "Email already in use"


class TestAccountsFromBeforeThisRule:
    @pytest.fixture
    def twins(self, db_session):
        """Two real accounts that differ only by case, each with its own password."""
        users = [
            models.User(
                email=email, full_name=email, hashed_password=get_password_hash(password)
            )
            for email, password in (
                ("Ana@example.com", "first-pass-1"), ("ana@example.com", "second-pass-1")
            )
        ]
        db_session.add_all(users)
        db_session.commit()
        return users

    def test_each_still_signs_in_to_their_own(self, client, twins):
        for user, password in zip(twins, ("first-pass-1", "second-pass-1"), strict=True):
            session = login(client, user.email, password).json()
            assert me(client, session)["id"] == user.id

    def test_a_token_never_reaches_the_other_account(self, client, twins, db_session):
        _, second = twins
        token = create_access_token(data={"sub": second.email})
        db_session.delete(second)
        db_session.commit()
        response = client.get("/users/me", headers={"Authorization": f"Bearer {token}"})
        assert response.status_code == 401

    def test_a_capitalised_account_signs_in_in_lower_case(self, client, db_session):
        db_session.add(models.User(
            email="Old@example.com", full_name="Old",
            hashed_password=get_password_hash(PASSWORD),
        ))
        db_session.commit()
        assert login(client, "old@example.com").status_code == 200
