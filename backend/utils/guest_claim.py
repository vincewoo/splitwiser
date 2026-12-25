"""Claiming a guest's seat as part of opening an account from a share link."""

from sqlalchemy.orm import Session

import models


def claim_guest_for_new_user(db: Session, user: models.User, guest_id: int, share_link_id: str) -> int | None:
    """
    Claim a guest profile for a newly registered user.
    Returns claimed_group_id if successful, None otherwise.
    """
    # Validate guest and group access
    guest = db.query(models.GuestMember).filter(models.GuestMember.id == guest_id).first()
    if not guest:
        print(f"Failed to claim guest {guest_id}: Guest not found")
        return None

    # Check if group matches share link
    group = db.query(models.Group).filter(
        models.Group.id == guest.group_id,
        models.Group.share_link_id == share_link_id,
        models.Group.is_public == True
    ).first()

    if not group:
        print(f"Failed to claim guest {guest_id}: Invalid share link or group not public")
        return None

    if guest.claimed_by_id:
        print(f"Failed to claim guest {guest_id}: Already claimed")
        return None

    # Proceed with claiming
    guest.claimed_by_id = user.id
    claimed_group_id = None

    # Add user to group members if not already
    member = db.query(models.GroupMember).filter(
        models.GroupMember.group_id == group.id,
        models.GroupMember.user_id == user.id
    ).first()

    if not member:
        db_member = models.GroupMember(group_id=group.id, user_id=user.id)

        # Transfer the guest's managed_by relationship to the new member
        if guest.managed_by_id and guest.managed_by_type == 'guest':
            # Check if the manager guest was also claimed
            manager_guest = db.query(models.GuestMember).filter(
                models.GuestMember.id == guest.managed_by_id
            ).first()
            if manager_guest and manager_guest.claimed_by_id:
                # Manager guest was claimed, update to point to the user who claimed it
                db_member.managed_by_id = manager_guest.claimed_by_id
                db_member.managed_by_type = 'user'
            else:
                # Manager guest not claimed yet, keep the guest reference
                db_member.managed_by_id = guest.managed_by_id
                db_member.managed_by_type = 'guest'
        elif guest.managed_by_id and guest.managed_by_type == 'user':
            # Already managed by a user, preserve that relationship
            db_member.managed_by_id = guest.managed_by_id
            db_member.managed_by_type = 'user'

        db.add(db_member)
        claimed_group_id = group.id

    # Update past expenses/splits to point to the user instead of guest
    db.query(models.ExpenseSplit).filter(
        models.ExpenseSplit.user_id == guest.id,
        models.ExpenseSplit.is_guest == True
    ).update({
        "user_id": user.id,
        "is_guest": False
    })

    db.query(models.ExpenseItemAssignment).filter(
        models.ExpenseItemAssignment.user_id == guest.id,
        models.ExpenseItemAssignment.is_guest == True
    ).update({
        "user_id": user.id,
        "is_guest": False
    })

    db.query(models.Expense).filter(
        models.Expense.payer_id == guest.id,
        models.Expense.payer_is_guest == True
    ).update({
        "payer_id": user.id,
        "payer_is_guest": False
    })

    # Update managed guests to be managed by the new user
    managed_guests = db.query(models.GuestMember).filter(
        models.GuestMember.managed_by_id == guest.id,
        models.GuestMember.managed_by_type == 'guest'
    ).all()

    for mg in managed_guests:
        mg.managed_by_id = user.id
        mg.managed_by_type = 'user'

    # Clear the guest's managed_by fields to prevent double-counting in balance calculations
    # The management relationship has been transferred to the GroupMember above
    guest.managed_by_id = None
    guest.managed_by_type = None

    print(f"Successfully claimed guest {guest_id} for user {user.id}")
    return claimed_group_id
