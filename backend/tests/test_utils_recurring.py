"""Unit tests for the recurring-expense maths: dates and shares."""

from datetime import date
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from utils.recurring import known_timezone, next_occurrence, resplit


@pytest.mark.parametrize("start, frequency, after, expected", [
    # The first date has not come yet.
    ("2027-01-15", "monthly", "2027-01-01", "2027-01-15"),
    ("2027-01-01", "weekly", "2027-01-01", "2027-01-08"),
    ("2027-01-01", "weekly", "2027-01-07", "2027-01-08"),
    ("2027-01-01", "biweekly", "2027-01-08", "2027-01-15"),
    ("2027-01-15", "monthly", "2027-01-15", "2027-02-15"),
    ("2027-01-15", "monthly", "2027-03-14", "2027-03-15"),
    ("2026-12-01", "monthly", "2026-12-01", "2027-01-01"),
    ("2026-11-30", "quarterly", "2026-11-30", "2027-02-28"),
    ("2026-11-30", "quarterly", "2027-02-28", "2027-05-30"),
    # The 31st holds to a short month's last day, then returns to the 31st.
    ("2027-01-31", "monthly", "2027-01-31", "2027-02-28"),
    ("2027-01-31", "monthly", "2027-02-28", "2027-03-31"),
    # Leap day.
    ("2024-02-29", "yearly", "2024-02-29", "2025-02-28"),
    ("2024-02-29", "yearly", "2027-02-28", "2028-02-29"),
])
def test_next_occurrence(start, frequency, after, expected):
    assert next_occurrence(
        date.fromisoformat(start), frequency, date.fromisoformat(after)
    ) == date.fromisoformat(expected)


def _split(percentage=None, shares=None):
    return SimpleNamespace(percentage=percentage, shares=shares)


def test_resplit_equal_gives_odd_cents_to_the_first():
    assert resplit(1000, [_split()] * 3, "EQUAL") == [334, 333, 333]


def test_resplit_percent_and_shares_keep_their_proportions():
    assert resplit(2000, [_split(percentage=75), _split(percentage=25)], "PERCENT") == [1500, 500]
    assert resplit(1000, [_split(shares=2), _split(shares=1)], "SHARES") == [667, 333]


def test_resplit_never_charges_somebody_with_no_share():
    shares = resplit(1001, [_split(percentage=0), _split(percentage=50), _split(percentage=50)], "PERCENT")
    assert shares == [0, 501, 500]


def test_resplit_refuses_exact():
    with pytest.raises(HTTPException) as err:
        resplit(1000, [_split()], "EXACT")
    assert err.value.status_code == 400


def test_unknown_timezone_falls_back_to_utc():
    assert known_timezone("America/Los_Angeles") == "America/Los_Angeles"
    assert known_timezone("Not/AZone") == "UTC"
    assert known_timezone("../../etc/passwd") == "UTC"
    assert known_timezone("") == "UTC"
