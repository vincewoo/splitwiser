"""Which access tokens the API accepts. Forged ones must all get a plain 401."""

import base64
import json
import time

import jwt
import pytest

import auth


def segment(value: dict) -> str:
    return base64.urlsafe_b64encode(json.dumps(value).encode()).decode().rstrip("=")


def me(client, token):
    return client.get("/users/me", headers={"Authorization": f"Bearer {token}"})


@pytest.fixture
def claims(test_user):
    return {"sub": test_user.email, "exp": int(time.time()) + 600, "type": "access"}


def test_a_token_from_sign_in_works(client, test_user):
    session = client.post(
        "/token", data={"username": test_user.email, "password": "password123"}
    ).json()
    assert me(client, session["access_token"]).json()["id"] == test_user.id


def test_a_token_signed_with_another_key_is_refused(client, claims):
    token = jwt.encode(claims, "somebody-elses-key-of-a-decent-length", "HS256")
    assert me(client, token).status_code == 401


def test_an_unsigned_token_is_refused(client, claims):
    token = f"{segment({'alg': 'none', 'typ': 'JWT'})}.{segment(claims)}."
    assert me(client, token).status_code == 401


def test_another_algorithm_is_refused_even_with_the_right_key(client, claims):
    token = jwt.encode(claims, auth.SECRET_KEY, "HS512")
    assert me(client, token).status_code == 401


def test_claims_changed_after_signing_are_refused(client, claims):
    header, _, signature = jwt.encode(claims, auth.SECRET_KEY, "HS256").split(".")
    forged = segment({**claims, "sub": "somebody@example.com"})
    assert me(client, f"{header}.{forged}.{signature}").status_code == 401


@pytest.mark.parametrize("changes", [
    {"exp": 1}, {"sub": None}, {"sub": 7}, {"sub": "nobody@example.com"},
])
def test_unusable_claims_are_refused(client, claims, changes):
    token = jwt.encode({**claims, **changes}, auth.SECRET_KEY, "HS256")
    assert me(client, token).status_code == 401


@pytest.mark.parametrize("token", ["", "nonsense", "a.b.c"])
def test_things_that_are_not_tokens_are_refused(client, token):
    assert me(client, token).status_code == 401
