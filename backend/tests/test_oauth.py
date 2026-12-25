"""Google sign-in. Google's own token check is stubbed; the rest is real."""

from datetime import datetime, timedelta
from unittest.mock import AsyncMock, patch

import pytest

import auth
import models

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
