"""Friend requests, and the older add-by-email route that skips them."""

from unittest.mock import AsyncMock, patch

import pytest

import models
from auth import create_access_token


def headers_for(user):
    return {"Authorization": f"Bearer {create_access_token(data={'sub': user.email})}"}


@pytest.fixture
def ana(db_session):
    user = models.User(email="ana@example.com", hashed_password="x", full_name="Ana")
    db_session.add(user)
    db_session.commit()
    return user


@pytest.fixture(autouse=True)
def sent_emails():
    with patch(
        "routers.friends.send_friend_request_email", new_callable=AsyncMock
    ) as send:
        yield send


def send_request(client, sender_headers, recipient):
    return client.post(
        "/friends/request", json={"user_id": recipient.id}, headers=sender_headers
    )


def friend_ids(client, headers):
    return [f["id"] for f in client.get("/friends", headers=headers).json()]


class TestAddedByEmailWhileARequestIsPending:
    @pytest.mark.parametrize("adder", ["sender", "recipient"])
    def test_the_request_is_settled(self, client, auth_headers, test_user, ana, adder):
        send_request(client, auth_headers, ana)
        if adder == "sender":
            client.post("/friends", json={"email": ana.email}, headers=auth_headers)
        else:
            client.post(
                "/friends", json={"email": test_user.email}, headers=headers_for(ana)
            )

        count = client.get("/friends/requests/count", headers=headers_for(ana)).json()
        assert count == {"count": 0}
        assert friend_ids(client, auth_headers) == [ana.id]

    def test_accepting_a_request_between_friends_does_not_befriend_them_twice(
        self, client, auth_headers, test_user, ana, db_session
    ):
        """Requests left pending beside a friendship by the earlier behaviour."""
        request_id = send_request(client, auth_headers, ana).json()["id"]
        db_session.add(models.Friendship(user_id1=ana.id, user_id2=test_user.id))
        db_session.commit()

        accepted = client.post(
            f"/friends/requests/{request_id}/accept", headers=headers_for(ana)
        )

        assert accepted.status_code == 200
        assert db_session.query(models.Friendship).count() == 1

    def test_a_friendship_already_stored_twice_is_listed_once(
        self, client, auth_headers, test_user, ana, db_session
    ):
        db_session.add_all([
            models.Friendship(user_id1=test_user.id, user_id2=ana.id),
            models.Friendship(user_id1=ana.id, user_id2=test_user.id),
        ])
        db_session.commit()
        assert friend_ids(client, auth_headers) == [ana.id]
