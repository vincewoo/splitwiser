"""Google sign-in. Google's own token check is stubbed; the rest is real."""

from datetime import datetime, timedelta
from unittest.mock import AsyncMock, patch

import pytest

import auth
import models
from oauth.google import GoogleOAuthError

PASSWORD = "password123"


@pytest.fixture
def google(client):
    """Sign in with Google as whoever the keyword arguments describe."""

    def sign_in(body=None, **identity):
        info = {
            "google_id": "google-1",
            "email": "test@example.com",
            "email_verified": True,
            "name": "Test User",
            "picture": None,
            **identity,
        }
        with patch("routers.oauth.verify_google_token", return_value=info):
            return client.post(
                "/auth/google/authenticate", json={"id_token": "stub", **(body or {})}
            )

    return sign_in


def password_login(client, email="test@example.com"):
    return client.post("/token", data={"username": email, "password": PASSWORD})


class TestLinkingAnExistingAccount:
    def test_an_unproven_password_and_session_stop_working(
        self, client, google, test_user
    ):
        """Whoever registered the address first may not be the person who owns it."""
        squatter = password_login(client).json()

        response = google()

        assert response.status_code == 200
        assert response.json()["account_linked"] is True
        assert password_login(client).status_code == 401
        refreshed = client.post(
            "/auth/refresh", json={"refresh_token": squatter["refresh_token"]}
        )
        assert refreshed.status_code == 401

    def test_pending_email_links_stop_working(
        self, client, google, test_user, db_session
    ):
        """A change-of-email link asked for beforehand would hand the account back."""
        expires = datetime.utcnow() + timedelta(hours=1)
        db_session.add_all([
            models.EmailVerificationToken(
                user_id=test_user.id, new_email="squatter@example.com",
                token_hash=auth.hash_token("change"), expires_at=expires,
            ),
            models.PasswordResetToken(
                user_id=test_user.id, token_hash=auth.hash_token("reset"),
                expires_at=expires,
            ),
        ])
        db_session.commit()

        google()

        with patch("routers.profile.is_email_configured", return_value=True), \
             patch("routers.password_recovery.is_email_configured", return_value=True):
            change = client.post("/auth/verify-email", json={"token": "change"})
            reset = client.post(
                "/auth/reset-password",
                json={"token": "reset", "new_password": "squatter-pass-1"},
            )
        assert change.status_code == 400
        assert reset.status_code == 400
        db_session.refresh(test_user)
        assert test_user.email == "test@example.com"

    def test_the_new_session_works(self, client, google, test_user):
        session = google().json()
        me = client.get(
            "/users/me", headers={"Authorization": f"Bearer {session['access_token']}"}
        )
        assert me.json()["id"] == test_user.id
        assert client.post(
            "/auth/refresh", json={"refresh_token": session["refresh_token"]}
        ).status_code == 200

    def test_a_verified_owner_keeps_their_password(
        self, client, google, test_user, db_session
    ):
        test_user.email_verified = True
        db_session.commit()
        before = password_login(client).json()

        assert google().json()["account_linked"] is True

        assert password_login(client).status_code == 200
        assert client.post(
            "/auth/refresh", json={"refresh_token": before["refresh_token"]}
        ).status_code == 200
        db_session.refresh(test_user)
        assert test_user.auth_provider == "both"

    def test_a_google_only_account_is_told_it_has_no_password_to_change(
        self, client, google, test_user
    ):
        token = google().json()["access_token"]
        with patch("routers.profile.is_email_configured", return_value=True), \
             patch("routers.profile.send_password_changed_notification",
                   new_callable=AsyncMock):
            response = client.post(
                "/auth/change-password",
                json={"current_password": PASSWORD, "new_password": "another-pass-1"},
                headers={"Authorization": f"Bearer {token}"},
            )
        assert response.status_code == 400
        assert "Forgot password" in response.json()["detail"]


class TestSigningUp:
    def test_a_new_person_gets_an_account_and_returns_to_it(
        self, client, google, db_session
    ):
        first = google(email="new@example.com", name="New Person").json()
        assert first["is_new_user"] is True
        assert first["account_linked"] is False

        # Google's id is what identifies them, even once the address changes.
        again = google(email="renamed@example.com").json()
        assert again["is_new_user"] is False

        user = db_session.query(models.User).one()
        assert user.email == "new@example.com"
        assert user.full_name == "New Person"
        assert user.email_verified is True
        assert user.hashed_password is None

    def test_a_nameless_google_account_is_named_after_its_address(self, google, db_session):
        google(email="ana@example.com", name=None)
        assert db_session.query(models.User).one().full_name == "ana"

    def test_a_google_only_account_cannot_sign_in_with_a_password(self, client, google):
        google(email="new@example.com")
        assert password_login(client, "new@example.com").status_code == 401

    def test_an_address_google_has_not_verified_is_refused(self, google, db_session):
        assert google(email_verified=False).status_code == 400
        assert db_session.query(models.User).count() == 0

    def test_a_token_google_rejects_is_refused(self, client):
        with patch(
            "routers.oauth.verify_google_token", side_effect=GoogleOAuthError("expired")
        ):
            response = client.post("/auth/google/authenticate", json={"id_token": "bad"})
        assert response.status_code == 401


class TestClaimingAGuestWhileSigningUp:
    @pytest.fixture
    def shared(self, client, auth_headers, test_user):
        """A shared group where the guest Bob owes Test User $10."""
        group_id = client.post(
            "/groups", json={"name": "Trip", "default_currency": "USD"},
            headers=auth_headers,
        ).json()["id"]
        guest_id = client.post(
            f"/groups/{group_id}/guests", json={"name": "Bob"}, headers=auth_headers
        ).json()["id"]
        link = client.post(
            f"/groups/{group_id}/share", headers=auth_headers
        ).json()["share_link_id"]
        response = client.post("/expenses", headers=auth_headers, json={
            "description": "Cabin", "amount": 2000, "currency": "USD",
            "date": "2026-01-01", "payer_id": test_user.id, "group_id": group_id,
            "split_type": "EQUAL",
            "splits": [
                {"user_id": test_user.id, "amount_owed": 1000, "is_guest": False},
                {"user_id": guest_id, "amount_owed": 1000, "is_guest": True},
            ],
        })
        assert response.status_code == 200, response.text
        return group_id, guest_id, link

    def test_the_guests_seat_and_debt_become_theirs(self, client, google, shared):
        group_id, guest_id, link = shared
        session = google(
            {"claim_guest_id": guest_id, "share_link_id": link},
            email="bob@example.com", name="Robert",
        ).json()

        assert session["claimed_group_id"] == group_id
        headers = {"Authorization": f"Bearer {session['access_token']}"}
        assert client.get(f"/groups/{group_id}", headers=headers).json()["guests"] == []
        balances = client.get(f"/groups/{group_id}/balances", headers=headers).json()
        assert {b["full_name"]: b["amount"] for b in balances} == {
            "Test User": 1000, "Robert": -1000,
        }

    def test_the_wrong_link_opens_an_account_but_claims_nothing(
        self, client, google, shared, auth_headers
    ):
        group_id, guest_id, _ = shared
        response = google(
            {"claim_guest_id": guest_id, "share_link_id": "guessed"},
            email="mallory@example.com",
        )
        assert response.status_code == 200
        assert response.json()["claimed_group_id"] is None
        group = client.get(f"/groups/{group_id}", headers=auth_headers).json()
        assert [g["name"] for g in group["guests"]] == ["Bob"]
        assert len(group["members"]) == 1

    def test_a_guest_can_only_be_claimed_once(self, google, shared):
        _, guest_id, link = shared
        claim = {"claim_guest_id": guest_id, "share_link_id": link}
        google(claim, email="bob@example.com")
        second = google(claim, google_id="google-2", email="late@example.com")
        assert second.json()["claimed_group_id"] is None
