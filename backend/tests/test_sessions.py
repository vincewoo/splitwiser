"""Refresh tokens over HTTP: what keeps a session alive and what ends it."""

from datetime import datetime, timedelta

import pytest

import auth
import models


@pytest.fixture
def session(client, test_user):
    response = client.post(
        "/token", data={"username": test_user.email, "password": "password123"}
    )
    assert response.status_code == 200
    return response.json()


def refresh(client, token):
    return client.post("/auth/refresh", json={"refresh_token": token})


def test_a_refresh_token_buys_a_working_access_token(client, test_user, session):
    response = refresh(client, session["refresh_token"])
    assert response.status_code == 200
    me = client.get(
        "/users/me",
        headers={"Authorization": f"Bearer {response.json()['access_token']}"},
    )
    assert me.json()["id"] == test_user.id


def test_logging_out_ends_this_session_and_no_other(client, test_user, session):
    elsewhere = client.post(
        "/token", data={"username": test_user.email, "password": "password123"}
    ).json()

    client.post("/auth/logout", json={"refresh_token": session["refresh_token"]})

    assert refresh(client, session["refresh_token"]).status_code == 401
    assert refresh(client, elsewhere["refresh_token"]).status_code == 200


def test_logging_out_twice_is_harmless(client, session):
    for _ in range(2):
        response = client.post(
            "/auth/logout", json={"refresh_token": session["refresh_token"]}
        )
        assert response.status_code == 200


def test_tokens_that_do_not_work(client, test_user, db_session, session):
    db_session.add(models.RefreshToken(
        user_id=test_user.id,
        token_hash=auth.hash_token("expired"),
        expires_at=datetime.utcnow() - timedelta(seconds=1),
    ))
    db_session.commit()
    assert refresh(client, "expired").status_code == 401
    assert refresh(client, "made-up").status_code == 401
    # The two kinds of token are not interchangeable.
    assert refresh(client, session["access_token"]).status_code == 401


def test_only_the_hash_is_stored(db_session, session):
    stored = db_session.query(models.RefreshToken).one()
    assert stored.token_hash == auth.hash_token(session["refresh_token"])
    assert stored.token_hash != session["refresh_token"]


def test_an_expired_access_token_is_refused(client, test_user):
    token = auth.create_access_token(
        {"sub": test_user.email}, expires_delta=timedelta(seconds=-1)
    )
    response = client.get("/users/me", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 401
