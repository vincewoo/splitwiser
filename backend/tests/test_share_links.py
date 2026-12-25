
from models import GuestMember


def test_share_group_flow(client, auth_headers, test_user):
    # 1. Create Group
    res = client.post("/groups", json={"name": "Shared Group", "default_currency": "USD"}, headers=auth_headers)
    assert res.status_code == 200
    group_id = res.json()["id"]

    # 2. Enable Sharing - returns Group schema
    res = client.post(f"/groups/{group_id}/share", headers=auth_headers)
    assert res.status_code == 200
    share_data = res.json()
    assert share_data["is_public"] == True
    assert share_data["share_link_id"] is not None
    share_link_id = share_data["share_link_id"]

    # 3. Access Public Group Details (No Auth) - route is /groups/public/{share_link_id}
    res = client.get(f"/groups/public/{share_link_id}")
    assert res.status_code == 200
    data = res.json()
    assert data["name"] == "Shared Group"
    assert data["is_public"] == True

    # 4. Access Public Expenses
    # Add expense first
    client.post("/expenses", json={
        "description": "Lunch",
        "amount": 1000,
        "currency": "USD",
        "date": "2023-01-01",
        "payer_id": test_user.id,
        "payer_is_guest": False,
        "group_id": group_id,
        "splits": [{"user_id": test_user.id, "is_guest": False, "amount_owed": 1000}],
        "split_type": "EQUAL"
    }, headers=auth_headers)

    res = client.get(f"/groups/public/{share_link_id}/expenses")
    assert res.status_code == 200
    expenses = res.json()
    assert len(expenses) == 1
    assert expenses[0]["description"] == "Lunch"
    expense_id = expenses[0]["id"]

    # 4b. Access Public Expense Detail
    res = client.get(f"/groups/public/{share_link_id}/expenses/{expense_id}")
    assert res.status_code == 200
    detail = res.json()
    assert detail["description"] == "Lunch"
    assert detail["amount"] == 1000
    assert len(detail["splits"]) == 1

    # 5. Access Public Balances
    res = client.get(f"/groups/public/{share_link_id}/balances")
    assert res.status_code == 200

    # 6. Disable Sharing - returns Group schema
    res = client.delete(f"/groups/{group_id}/share", headers=auth_headers)
    assert res.status_code == 200
    data = res.json()
    assert data["is_public"] == False

    # 7. Access Public Link should fail
    res = client.get(f"/groups/public/{share_link_id}")
    assert res.status_code == 404


def test_guest_claiming(client, auth_headers, db_session, test_user):
    # 1. Create Group
    res = client.post("/groups", json={"name": "Guest Group", "default_currency": "USD"}, headers=auth_headers)
    group_id = res.json()["id"]

    # 2. Add Guest
    res = client.post(f"/groups/{group_id}/guests", json={"name": "Guest Bob"}, headers=auth_headers)
    guest_id = res.json()["id"]

    # 3. Share Group
    res = client.post(f"/groups/{group_id}/share", headers=auth_headers)
    share_link_id = res.json()["share_link_id"]

    # 4. Register new user with claim - returns Token schema
    claim_payload = {
        "email": "bob@example.com",
        "password": "password123",
        "full_name": "Bob Real",
        "claim_guest_id": guest_id,
        "share_link_id": share_link_id
    }
    res = client.post("/register", json=claim_payload)
    if res.status_code != 200:
        print(res.json())
    assert res.status_code == 200
    assert "access_token" in res.json()

    # 5. Log in as new user and find user ID
    res = client.post("/token", data={"username": "bob@example.com", "password": "password123"})
    new_token = res.json()["access_token"]
    new_headers = {"Authorization": f"Bearer {new_token}"}

    # Get user ID from /users/me
    me_res = client.get("/users/me", headers=new_headers)
    new_user_id = me_res.json()["id"]

    res = client.get(f"/groups/{group_id}", headers=new_headers)
    assert res.status_code == 200
    group_data = res.json()

    # Check that new user is a member
    members = group_data["members"]
    assert any(m["user_id"] == new_user_id for m in members)

    # Check that guest is claimed
    db_session.expire_all()
    guest = db_session.query(GuestMember).filter(GuestMember.id == guest_id).first()
    assert guest is not None
    assert guest.claimed_by_id == new_user_id


def _shared_group(client, headers):
    group_id = client.post(
        "/groups", json={"name": "Shared", "default_currency": "USD"}, headers=headers
    ).json()["id"]
    link = client.post(f"/groups/{group_id}/share", headers=headers).json()["share_link_id"]
    return group_id, link


def _register(client, email, **extra):
    res = client.post(
        "/register",
        json={"email": email, "password": "password123", "full_name": "New Person", **extra},
    )
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


def test_sharing_twice_keeps_the_same_link(client, auth_headers):
    group_id, link = _shared_group(client, auth_headers)
    again = client.post(f"/groups/{group_id}/share", headers=auth_headers).json()
    assert again["share_link_id"] == link


def test_a_link_turned_off_stays_dead_when_sharing_is_turned_back_on(client, auth_headers):
    group_id, old = _shared_group(client, auth_headers)
    client.delete(f"/groups/{group_id}/share", headers=auth_headers)

    new = client.post(f"/groups/{group_id}/share", headers=auth_headers).json()["share_link_id"]

    assert new != old
    assert client.get(f"/groups/public/{new}").status_code == 200
    for path in ("", "/expenses", "/balances", "/summary"):
        assert client.get(f"/groups/public/{old}{path}").status_code == 404


def test_a_link_turned_off_cannot_be_used_to_join(client, auth_headers):
    group_id, link = _shared_group(client, auth_headers)
    stranger = _register(client, "stranger@example.com")
    client.delete(f"/groups/{group_id}/share", headers=auth_headers)

    assert client.post(f"/groups/public/{link}/join", headers=stranger).status_code == 404
    assert client.get(f"/groups/{group_id}", headers=stranger).status_code == 403


def test_any_member_can_turn_the_link_off_but_an_outsider_cannot(client, auth_headers):
    group_id, link = _shared_group(client, auth_headers)
    joiner = _register(client, "joiner@example.com")
    outsider = _register(client, "outsider@example.com")
    assert client.post(f"/groups/public/{link}/join", headers=joiner).status_code == 200

    assert client.delete(f"/groups/{group_id}/share", headers=outsider).status_code == 403
    assert client.get(f"/groups/public/{link}").status_code == 200

    assert client.delete(f"/groups/{group_id}/share", headers=joiner).status_code == 200
    assert client.get(f"/groups/public/{link}").status_code == 404
    # Turning it off is not eviction: people who joined stay.
    assert client.get(f"/groups/{group_id}", headers=joiner).status_code == 200


def test_members_see_whether_the_link_is_on(client, auth_headers):
    group_id, link = _shared_group(client, auth_headers)
    group = client.get(f"/groups/{group_id}", headers=auth_headers).json()
    assert (group["is_public"], group["share_link_id"]) == (True, link)

    client.delete(f"/groups/{group_id}/share", headers=auth_headers)
    assert client.get(f"/groups/{group_id}", headers=auth_headers).json()["is_public"] is False
