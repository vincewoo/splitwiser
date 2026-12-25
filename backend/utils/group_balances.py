"""The per-person balance rows a group shows, to its members and on its share link."""

from typing import Callable, Dict, List, Optional, Tuple

from sqlalchemy.orm import Session

import models
import schemas
from utils.balances import _group_managed_pairs, calculate_raw_balances, is_dust
from utils.currency import format_currency

Key = Tuple[int, bool]  # (id, is_guest)


def build_group_balances(
    db: Session,
    group_id: int,
    convert_to: Optional[str],
    user_display_name: Callable[["models.User"], str],
) -> List[schemas.GroupBalance]:
    """
    Net balances for a group, with everyone settled for by somebody else folded
    into that person and named in their ``managed_guests`` breakdown.

    The member view and the public share page both come through here, so the
    two cannot disagree. The breakdown is recorded as each balance is folded,
    from the amounts being folded, so it uses the same exchange rates as the
    balance beside it and leaves out anyone who was not actually folded (a
    management loop).

    Args:
        db: Database session.
        group_id: The group.
        convert_to: Convert everything to this currency; ``None`` gives one row
            per person per currency.
        user_display_name: How to name an account. The public page must pass one
            that does not reveal email addresses.
    """
    # One shape for both modes: (id, is_guest) -> {currency: amount}.
    balances: Dict[Key, Dict[str, float]]
    if convert_to:
        converted = calculate_raw_balances(db, group_id, convert_to)
        balances = {key: {convert_to: amount} for key, amount in converted.items()}
    else:
        balances = calculate_raw_balances(db, group_id)

    if not balances:
        return []

    # (manager, currency) -> [(who was folded in, how much)]
    folded: Dict[Tuple[Key, str], List[Tuple[Key, float]]] = {}
    for source_key, manager_key in _group_managed_pairs(db, group_id):
        if source_key not in balances:
            continue
        manager_balances = balances.setdefault(manager_key, {})
        for currency, amount in balances.pop(source_key).items():
            manager_balances[currency] = manager_balances.get(currency, 0) + amount
            folded.setdefault((manager_key, currency), []).append((source_key, amount))

    keys = set(balances) | {key for parts in folded.values() for key, _ in parts}
    names = _display_names(db, keys, user_display_name)

    # Converted amounts are fractional cents; truncate balance and breakdown
    # alike so they still match. Native amounts are already whole.
    def shown(amount: float) -> float:
        return int(amount) if convert_to else amount

    rows = []
    for key, currencies in balances.items():
        for currency, amount in currencies.items():
            # A net that rounds to zero cents is settled: conversion dust must
            # drop out exactly as a true zero does.
            if is_dust(amount):
                continue

            # Two people with the same name share one line.
            breakdown: Dict[str, float] = {}
            for source_key, part in folded.get((key, currency), []):
                name = names[source_key]
                breakdown[name] = breakdown.get(name, 0) + part

            participant_id, is_guest = key
            rows.append(schemas.GroupBalance(
                user_id=participant_id,
                is_guest=is_guest,
                full_name=names[key],
                amount=shown(amount),
                currency=currency,
                managed_guests=[
                    f"{name} ({format_currency(shown(part), currency)})"
                    for name, part in breakdown.items()
                ],
            ))
    return rows


def _display_names(
    db: Session,
    keys: "set[Key]",
    user_display_name: Callable[["models.User"], str],
) -> Dict[Key, str]:
    """Name every participant in at most two queries. A claimed guest goes by
    the name of the account that claimed them."""
    guest_ids = {pid for pid, is_guest in keys if is_guest}
    guests = {
        g.id: g
        for g in db.query(models.GuestMember).filter(models.GuestMember.id.in_(guest_ids))
    } if guest_ids else {}

    user_ids = {pid for pid, is_guest in keys if not is_guest}
    user_ids |= {g.claimed_by_id for g in guests.values() if g.claimed_by_id}
    users = {
        u.id: u for u in db.query(models.User).filter(models.User.id.in_(user_ids))
    } if user_ids else {}

    names: Dict[Key, str] = {}
    for pid, is_guest in keys:
        if is_guest:
            guest = guests.get(pid)
            claimer = users.get(guest.claimed_by_id) if guest else None
            if claimer:
                names[(pid, is_guest)] = user_display_name(claimer)
            else:
                names[(pid, is_guest)] = guest.name if guest else "Unknown Guest"
        else:
            user = users.get(pid)
            names[(pid, is_guest)] = user_display_name(user) if user else "Unknown User"
    return names
