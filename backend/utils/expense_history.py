"""
An expense's history: who added, changed, deleted and restored it.

Any member of a group can change or delete any of its expenses, so a balance can
move without the person it belongs to having touched anything. This is the record
that explains it.

Whatever writes an expense calls ``record_event`` before it commits, so the
entry and the change land together or not at all. That includes code that adds
expenses without going through ``POST /expenses``.

An update stores what changed, not a copy of the expense. Each change is a dict:

* ``field``: ``description``, ``amount``, ``date``, ``payer``, ``kind``,
  ``split_type``, ``icon``, ``notes`` or ``receipt``; or ``share`` (what one
  person owes), ``item`` (a line's price) or ``item_people`` (who is on it);
* ``before`` / ``after``: text, or ``{"cents", "currency"}``; null for nothing;
* ``name``: whose share or which item, and ``user_id`` for an account's share.

Names are stored as they read at the time, so an entry goes on making sense
after a guest is merged or somebody leaves the group.
"""

import json
from typing import Any, Dict, List, Optional

from sqlalchemy.orm import Session

import models
import schemas
from utils.display import get_public_user_display_name

CREATED = "created"
UPDATED = "updated"
DELETED = "deleted"
RESTORED = "restored"

_PLAIN_FIELDS = (
    "description", "amount", "date", "payer", "kind", "split_type", "icon", "notes", "receipt",
)


def record_event(
    db: Session,
    expense: models.Expense,
    actor_id: int,
    action: str,
    changes: Optional[List[Dict[str, Any]]] = None,
) -> None:
    """
    Add an entry to the expense's history. The expense must be flushed.

    Does not commit: the caller's own commit saves both.
    """
    db.add(models.ExpenseEvent(
        expense_id=expense.id,
        actor_id=actor_id,
        action=action,
        changes=json.dumps(changes) if changes else None,
    ))


def expense_state(db: Session, expense: models.Expense) -> Dict[str, Any]:
    """Everything about an expense that an edit can change, names resolved."""
    splits = db.query(models.ExpenseSplit).filter(
        models.ExpenseSplit.expense_id == expense.id
    ).order_by(models.ExpenseSplit.id).all()
    ad_hoc = {
        g.id: g for g in db.query(models.ExpenseGuest).filter(
            models.ExpenseGuest.expense_id == expense.id
        ).order_by(models.ExpenseGuest.id)
    }
    items = db.query(models.ExpenseItem).filter(
        models.ExpenseItem.expense_id == expense.id
    ).order_by(models.ExpenseItem.id).all()
    assignments = db.query(models.ExpenseItemAssignment).filter(
        models.ExpenseItemAssignment.expense_item_id.in_([i.id for i in items])
    ).all() if items else []

    user_ids = {s.user_id for s in splits if not s.is_guest}
    guest_ids = {s.user_id for s in splits if s.is_guest}
    for a in assignments:
        if a.expense_guest_id is None:
            (guest_ids if a.is_guest else user_ids).add(a.user_id)
    if not expense.payer_is_expense_guest:
        (guest_ids if expense.payer_is_guest else user_ids).add(expense.payer_id)
    users = {
        u.id: get_public_user_display_name(u)
        for u in db.query(models.User).filter(models.User.id.in_(user_ids))
    }
    guests = {
        g.id: g.name
        for g in db.query(models.GuestMember).filter(models.GuestMember.id.in_(guest_ids))
    }

    def name_of(person_id: int, is_guest: bool, ad_hoc_id: Optional[int] = None) -> str:
        if ad_hoc_id is not None:
            return ad_hoc[ad_hoc_id].name if ad_hoc_id in ad_hoc else "Unknown guest"
        if is_guest:
            return guests.get(person_id, "Unknown guest")
        return users.get(person_id, "Unknown user")

    # Keyed by person rather than row: an edit rewrites every split.
    shares: Dict[Any, Dict[str, Any]] = {}
    for s in splits:
        share = shares.setdefault(("guest" if s.is_guest else "user", s.user_id), {
            "name": name_of(s.user_id, bool(s.is_guest)),
            "user_id": None if s.is_guest else s.user_id,
            "cents": 0,
        })
        share["cents"] += s.amount_owed or 0
    for g in ad_hoc.values():
        # One left on a bill that no longer charges them is not a share.
        if g.amount_owed:
            shares[("ad_hoc", g.id)] = {"name": g.name, "user_id": None, "cents": g.amount_owed}

    people_by_item: Dict[int, List[str]] = {}
    for a in assignments:
        people_by_item.setdefault(a.expense_item_id, []).append(
            name_of(a.user_id, bool(a.is_guest), a.expense_guest_id)
        )
    # Lines get new ids on every edit too, so they are matched by description,
    # counting repeats: the second "Beer" is compared with the second "Beer".
    lines: Dict[Any, Dict[str, Any]] = {}
    for item in items:
        repeat = sum(1 for (description, _) in lines if description == item.description)
        lines[(item.description, repeat)] = {
            "cents": item.price,
            "people": ", ".join(sorted(people_by_item.get(item.id, []))) or None,
        }

    return {
        "description": expense.description,
        "amount": {"cents": expense.amount, "currency": expense.currency},
        "date": expense.date,
        "payer": name_of(
            expense.payer_id,
            bool(expense.payer_is_guest),
            expense.payer_id if expense.payer_is_expense_guest else None,
        ),
        "kind": expense.kind,
        "split_type": expense.split_type or "EQUAL",
        "icon": expense.icon or None,
        "notes": expense.notes or None,
        "receipt": expense.receipt_image_path or None,
        "currency": expense.currency,
        "shares": shares,
        "lines": lines,
    }


def diff_states(before: Dict[str, Any], after: Dict[str, Any]) -> List[Dict[str, Any]]:
    """What changed between two ``expense_state`` snapshots, as change dicts."""
    changes: List[Dict[str, Any]] = [
        {"field": field, "before": before[field], "after": after[field]}
        for field in _PLAIN_FIELDS
        if before[field] != after[field]
    ]

    def money(state: Dict[str, Any], entry: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
        return None if entry is None else {"cents": entry["cents"], "currency": state["currency"]}

    for key in {**before["shares"], **after["shares"]}:
        old, new = before["shares"].get(key), after["shares"].get(key)
        if old is None or new is None or old["cents"] != new["cents"]:
            changes.append({
                "field": "share",
                "name": (new or old)["name"],
                "user_id": (new or old)["user_id"],
                "before": money(before, old),
                "after": money(after, new),
            })

    for key in {**before["lines"], **after["lines"]}:
        old, new = before["lines"].get(key), after["lines"].get(key)
        if old is None or new is None or old["cents"] != new["cents"]:
            changes.append({
                "field": "item",
                "name": key[0],
                "before": money(before, old),
                "after": money(after, new),
            })
        if old and new and old["people"] != new["people"]:
            changes.append({
                "field": "item_people",
                "name": key[0],
                "before": old["people"],
                "after": new["people"],
            })
    return changes


def read_history(db: Session, expense: models.Expense) -> List[schemas.ExpenseEventOut]:
    """The expense's history, newest first, always ending with who added it."""
    events = db.query(models.ExpenseEvent).filter(
        models.ExpenseEvent.expense_id == expense.id
    ).order_by(models.ExpenseEvent.id.desc()).all()

    actor_ids = {e.actor_id for e in events} | {expense.created_by_id}
    actors = {
        u.id: u for u in db.query(models.User).filter(models.User.id.in_(actor_ids - {None}))
    }
    history = [
        schemas.ExpenseEventOut(
            action=e.action,
            actor_id=e.actor_id,
            actor_name=get_public_user_display_name(actors.get(e.actor_id)),
            created_at=e.created_at,
            changes=json.loads(e.changes) if e.changes else [],
        )
        for e in events
    ]
    # Added before history was kept. Who is on the expense; when is not known.
    if not any(e.action == CREATED for e in events):
        history.append(schemas.ExpenseEventOut(
            action=CREATED,
            actor_id=expense.created_by_id,
            actor_name=get_public_user_display_name(actors.get(expense.created_by_id)),
        ))
    return history
