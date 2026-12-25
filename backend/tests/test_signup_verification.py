"""Signing up when the server can send email: no account until the link is confirmed."""

from datetime import datetime, timedelta
from unittest.mock import AsyncMock, patch

import pytest

import models
from auth import hash_token
from utils.email import send_signup_confirmation_email

PASSWORD = "password123"
EMAIL = "ana@example.com"


@pytest.fixture
def outbox():
    """Email switched on, with the (address, token) pairs it would have sent."""
    sent = []

    async def keep(to_email, token):
        sent.append((to_email, token))
        return True

    with patch("routers.auth.is_email_configured", return_value=True), patch(
        "routers.auth.send_signup_confirmation_email", side_effect=keep
    ):
        yield sent


def register(client, email=EMAIL, password=PASSWORD, **extra):
    return client.post(
        "/register",
        json={"email": email, "password": password, "full_name": "Ana", **extra},
    )


def login(client, email=EMAIL, password=PASSWORD):
    return client.post("/token", data={"username": email, "password": password})


def confirm(client, token):
    return client.post("/register/confirm", json={"token": token})


def resend(client, email=EMAIL, password=PASSWORD):
    return client.post("/register/resend", json={"email": email, "password": password})


def test_signing_up_sends_a_link_and_opens_no_account(client, outbox, db_session):
    response = register(client, "Ana@Example.com")

    assert response.status_code == 202
    assert response.json() == {"verification_required": True, "email": EMAIL}
    assert [to for to, _ in outbox] == [EMAIL]
    assert db_session.query(models.User).count() == 0
    # Only the hash is kept, so a leaked database opens nothing.
    assert db_session.query(models.PendingRegistration).one().token_hash == hash_token(outbox[0][1])


def test_the_link_opens_a_verified_account_and_signs_in(client, outbox, db_session):
    register(client)
    response = confirm(client, outbox[0][1])

    assert response.status_code == 200
    headers = {"Authorization": f"Bearer {response.json()['access_token']}"}
    profile = client.get("/users/me/profile", headers=headers).json()
    assert (profile["email"], profile["full_name"]) == (EMAIL, "Ana")
    assert profile["email_verified"] is True
    assert login(client).status_code == 200
    assert db_session.query(models.PendingRegistration).count() == 0


def test_a_link_works_once(client, outbox):
    register(client)
    confirm(client, outbox[0][1])
    assert confirm(client, outbox[0][1]).status_code == 400


def test_an_expired_link_is_refused(client, outbox, db_session):
    register(client)
    db_session.query(models.PendingRegistration).update(
        {"expires_at": datetime.utcnow() - timedelta(minutes=1)}
    )
    db_session.commit()

    assert confirm(client, outbox[0][1]).status_code == 400
    assert login(client).status_code == 401


def test_signing_in_early_says_to_confirm_but_only_to_who_signed_up(client, outbox):
    register(client)
    assert login(client).status_code == 403
    assert login(client, password="not-the-password").status_code == 401


def test_a_stranger_cannot_hold_somebody_elses_address(client, outbox):
    """The stranger never sees the link; the owner's own sign-up still works."""
    register(client, password="strangers-password")
    register(client)

    assert confirm(client, outbox[1][1]).status_code == 200
    assert login(client).status_code == 200
    assert login(client, password="strangers-password").status_code == 401
    assert confirm(client, outbox[0][1]).status_code == 400


def test_an_unconfirmed_address_cannot_be_added_as_a_friend(client, outbox, auth_headers):
    register(client)
    response = client.post("/friends", json={"email": EMAIL}, headers=auth_headers)
    assert response.status_code == 404


def test_another_link_can_be_sent_and_the_first_keeps_working(client, outbox):
    register(client)
    assert resend(client, password="not-the-password").status_code == 400
    assert resend(client).status_code == 202

    assert outbox[0][1] != outbox[1][1]
    assert confirm(client, outbox[0][1]).status_code == 200


def test_one_address_is_not_flooded(client, outbox, db_session):
    for _ in range(4):
        register(client)
    assert resend(client).status_code == 202
    assert register(client).status_code == 429
    assert resend(client).status_code == 429
    assert len(outbox) == 5
    assert register(client, "bo@example.com").status_code == 202

    db_session.query(models.PendingRegistration).update(
        {"created_at": datetime.utcnow() - timedelta(hours=2)}
    )
    db_session.commit()
    assert register(client).status_code == 202


def test_a_failed_email_is_reported_and_leaves_nothing_behind(client, db_session):
    with patch("routers.auth.is_email_configured", return_value=True), patch(
        "routers.auth.send_signup_confirmation_email", AsyncMock(return_value=False)
    ):
        assert register(client).status_code == 503
    assert db_session.query(models.PendingRegistration).count() == 0


def test_a_link_cannot_replace_an_account_opened_since(client, outbox, db_session):
    register(client)
    db_session.add(models.User(email=EMAIL, google_id="g", email_verified=True))
    db_session.commit()

    assert confirm(client, outbox[0][1]).status_code == 400
    assert login(client).status_code == 401
    assert db_session.query(models.User).count() == 1


def test_a_guest_seat_is_claimed_at_confirmation_not_before(
    client, outbox, auth_headers, db_session
):
    group = client.post(
        "/groups", json={"name": "Trip", "default_currency": "USD"}, headers=auth_headers
    ).json()
    guest = client.post(
        f"/groups/{group['id']}/guests", json={"name": "Ana"}, headers=auth_headers
    ).json()
    share = client.post(f"/groups/{group['id']}/share", headers=auth_headers).json()

    register(client, claim_guest_id=guest["id"], share_link_id=share["share_link_id"])
    seat = db_session.query(models.GuestMember).filter_by(id=guest["id"])
    assert seat.one().claimed_by_id is None

    response = confirm(client, outbox[0][1])
    assert response.json()["claimed_group_id"] == group["id"]
    db_session.expire_all()
    assert seat.one().claimed_by_id is not None


def test_accounts_from_before_this_still_sign_in(client, outbox, test_user):
    assert not test_user.email_verified
    assert login(client, "test@example.com").status_code == 200


def test_without_an_email_service_the_account_opens_straight_away(client):
    with patch("routers.auth.is_email_configured", return_value=False):
        response = register(client)
    assert response.status_code == 200
    assert response.json()["access_token"]
    assert login(client).status_code == 200


@pytest.mark.anyio
async def test_the_email_carries_the_link(anyio_backend):
    with patch("utils.email.send_email", AsyncMock(return_value=True)) as send:
        assert await send_signup_confirmation_email(EMAIL, "tok")
    to, _subject, html, text = send.call_args.args
    assert to == EMAIL
    assert "/confirm-signup/tok" in html
    assert "/confirm-signup/tok" in text


@pytest.fixture
def anyio_backend():
    return "asyncio"
