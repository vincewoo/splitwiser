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


@pytest.fixture
def stranger(db_session):
    user = models.User(email="stranger@example.com", hashed_password="x", full_name="S")
    db_session.add(user)
    db_session.commit()
    return user


class TestSending:
    def test_both_sides_see_it_and_the_recipient_is_emailed(
        self, client, auth_headers, test_user, ana, sent_emails
    ):
        assert send_request(client, auth_headers, ana).status_code == 200

        incoming = client.get("/friends/requests/incoming", headers=headers_for(ana)).json()
        outgoing = client.get("/friends/requests/outgoing", headers=auth_headers).json()
        assert [r["from_user_name"] for r in incoming] == ["Test User"]
        assert [r["to_user_name"] for r in outgoing] == ["Ana"]
        assert client.get(
            "/friends/requests/count", headers=headers_for(ana)
        ).json() == {"count": 1}
        sent_emails.assert_called_once_with(ana.email, "Ana", "Test User")

        # It is only a request so far.
        assert friend_ids(client, auth_headers) == []

    def test_who_cannot_be_asked(self, client, auth_headers, test_user, ana, db_session):
        assert send_request(client, auth_headers, test_user).status_code == 400
        missing = client.post(
            "/friends/request", json={"user_id": 99999}, headers=auth_headers
        )
        assert missing.status_code == 404
        db_session.add(models.Friendship(user_id1=ana.id, user_id2=test_user.id))
        db_session.commit()
        assert send_request(client, auth_headers, ana).status_code == 400

    def test_a_pending_request_blocks_another_in_either_direction(
        self, client, auth_headers, test_user, ana
    ):
        send_request(client, auth_headers, ana)
        assert send_request(client, auth_headers, ana).status_code == 400
        assert send_request(client, headers_for(ana), test_user).status_code == 400


class TestAnswering:
    @pytest.fixture
    def request_id(self, client, auth_headers, ana):
        return send_request(client, auth_headers, ana).json()["id"]

    def test_accepting_makes_them_friends_both_ways(
        self, client, auth_headers, test_user, ana, request_id
    ):
        response = client.post(
            f"/friends/requests/{request_id}/accept", headers=headers_for(ana)
        )
        assert response.json()["id"] == test_user.id
        assert friend_ids(client, auth_headers) == [ana.id]
        assert friend_ids(client, headers_for(ana)) == [test_user.id]

    def test_rejecting_leaves_them_strangers_and_free_to_ask_again(
        self, client, auth_headers, ana, request_id
    ):
        client.post(f"/friends/requests/{request_id}/reject", headers=headers_for(ana))
        assert friend_ids(client, auth_headers) == []
        assert client.get(
            "/friends/requests/outgoing", headers=auth_headers
        ).json() == []
        assert send_request(client, auth_headers, ana).status_code == 200

    def test_cancelling_takes_it_back(self, client, auth_headers, ana, request_id):
        response = client.delete(f"/friends/requests/{request_id}", headers=auth_headers)
        assert response.status_code == 200
        accepted = client.post(
            f"/friends/requests/{request_id}/accept", headers=headers_for(ana)
        )
        assert accepted.status_code == 404

    @pytest.mark.parametrize("action", ["accept", "reject"])
    def test_only_the_recipient_can_answer(
        self, client, auth_headers, ana, stranger, request_id, action, db_session
    ):
        for headers in (auth_headers, headers_for(stranger)):
            response = client.post(
                f"/friends/requests/{request_id}/{action}", headers=headers
            )
            assert response.status_code == 404
        assert db_session.query(models.FriendRequest).one().status == "pending"

    def test_only_the_sender_can_cancel(self, client, ana, stranger, request_id):
        for user in (ana, stranger):
            response = client.delete(
                f"/friends/requests/{request_id}", headers=headers_for(user)
            )
            assert response.status_code == 404

    def test_an_answer_is_final(self, client, ana, request_id):
        url = f"/friends/requests/{request_id}"
        client.post(f"{url}/reject", headers=headers_for(ana))
        assert client.post(f"{url}/accept", headers=headers_for(ana)).status_code == 404
