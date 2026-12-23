"""Provider-selection layer for flight price fetching. route_tracking.py
calls search_flights here instead of talking to fast_flights_client or
serpapi_client directly, so the active-provider choice (config.
flight_provider) and its fallback behavior live in exactly one place.

SerpApi runs underneath even when fast_flights is the configured provider,
in two cases:
  - round-trip searches: fast_flights_client has no return-leg resolution
    (see its module docstring), so these always go to SerpApi.
  - any search where fast-flights raises (site structure changed, blocked,
    network error, etc.) even after one free retry — logged clearly, then
    sent to SerpApi, within the run budget enforced by serpapi_client.

Results are memoized for the lifetime of the process (one cron run), so
routes sharing a leg — e.g. a +/-4 day batch with one fixed return date —
trigger a single search for it instead of one each.

fetch_return_leg is SerpApi-only regardless of provider: it's only ever
called after a round-trip search, which per the above is already always a
SerpApi search.
"""
import random
import time
from datetime import date
from typing import Optional

from . import config, fast_flights_client, serpapi_client
# Re-exported for route_tracking.py — these are provider-agnostic /
# SerpApi-only and don't need a dispatch layer of their own.
from .serpapi_client import FlightOption, cheapest_distinct_airlines, fetch_return_leg  # noqa: F401


# Spacing between scrapes: bursts from one runner IP are what gets Google to
# block us, and every block turns into a paid SerpApi search.
FAST_FLIGHTS_MIN_GAP_SECONDS = 1.5
FAST_FLIGHTS_RETRY_DELAY_SECONDS = 5
# After this many searches in a row fail (retry included), assume the runner
# is blocked and stop scraping for the rest of the run.
FAST_FLIGHTS_MAX_CONSECUTIVE_FAILURES = 3

_SearchKey = tuple[str, str, date, Optional[date]]
_results: dict[_SearchKey, list[FlightOption]] = {}
# Keys answered by SerpApi. It serves identical queries from its own cache for
# an hour, so re-asking can't return anything new.
_from_serpapi: set[_SearchKey] = set()
_consecutive_failures = 0
# One-way searches that can share a paid SerpApi search: each key maps to the
# list of keys (itself included) in its group. See group_routes.
_groups: dict[_SearchKey, list[_SearchKey]] = {}


def group_routes(searches: list[tuple[str, str, date]]) -> None:
    """Declares the one-way searches this run will need, so that if one has
    to go to SerpApi, others leaving from the same airport (or else arriving
    at the same one) on the same day are answered by that same search. E.g.
    HAN->SGN and HAN->VCA on one date cost 1 search instead of 2.
    """
    _groups.clear()
    keys = [(o, d, day, None) for o, d, day in dict.fromkeys(searches)]
    for side in (0, 1):  # shared origin first, then shared destination
        buckets: dict[tuple, list[_SearchKey]] = {}
        for key in keys:
            if key not in _groups:
                buckets.setdefault((key[side], key[2]), []).append(key)
        for members in buckets.values():
            if len(members) > 1:
                _groups.update((key, members) for key in members)


def _search_fast_flights(origin: str, destination: str, flight_date: date) -> list[FlightOption]:
    """fast-flights with pacing and one free retry before giving up."""
    global _consecutive_failures
    if _consecutive_failures >= FAST_FLIGHTS_MAX_CONSECUTIVE_FAILURES:
        raise fast_flights_client.FastFlightsError("skipped, too many consecutive failures in this run")

    time.sleep(FAST_FLIGHTS_MIN_GAP_SECONDS + random.random())
    try:
        options = fast_flights_client.search_flights(origin, destination, flight_date)
    except fast_flights_client.FastFlightsParseError:
        raise  # not a block: don't retry, don't count it toward one
    except fast_flights_client.FastFlightsError:
        time.sleep(FAST_FLIGHTS_RETRY_DELAY_SECONDS)
        try:
            options = fast_flights_client.search_flights(origin, destination, flight_date)
        except fast_flights_client.FastFlightsParseError:
            raise
        except fast_flights_client.FastFlightsError:
            _consecutive_failures += 1
            raise
    _consecutive_failures = 0
    return options


def can_refresh(origin: str, destination: str, flight_date: date,
                return_date: Optional[date] = None) -> bool:
    """False when repeating this search can't yield anything new."""
    return (origin, destination, flight_date, return_date) not in _from_serpapi


def refresh_flights(origin: str, destination: str, flight_date: date) -> list[FlightOption]:
    """Repeats a one-way search for free, bypassing the memo. Never spends
    SerpApi quota: on failure it returns the result already in hand.
    """
    key = (origin, destination, flight_date, None)
    try:
        options = _search_fast_flights(origin, destination, flight_date)
    except fast_flights_client.FastFlightsError as exc:
        print(f"[flight_provider] refresh failed for {origin}->{destination} on {flight_date}: {exc}")
        return _results.get(key, [])
    if len(options) > len(_results.get(key, [])):
        _results[key] = options
    return options


def search_flights(origin: str, destination: str, flight_date: date,
                    return_date: Optional[date] = None) -> list[FlightOption]:
    key = (origin, destination, flight_date, return_date)
    if key not in _results:
        _results[key] = _search_uncached(origin, destination, flight_date, return_date)
    return _results[key]


def _search_serpapi(origin: str, destination: str, flight_date: date,
                     return_date: Optional[date]) -> list[FlightOption]:
    key = (origin, destination, flight_date, return_date)
    pending = [k for k in _groups.get(key, []) if k not in _results]
    if len(pending) > 1:
        found = serpapi_client.search_flights(
            ",".join(sorted({k[0] for k in pending})), ",".join(sorted({k[1] for k in pending})), flight_date,
        )
        for k in pending:
            options = [o for o in found if (o.origin, o.destination) == k[:2]]
            # A route missing from a shared list may just have been crowded
            # out: leave it unanswered so it gets its own search.
            if options:
                _results[k] = options
                _from_serpapi.add(k)
        if key in _results:
            return _results[key]

    options = serpapi_client.search_flights(origin, destination, flight_date, return_date)
    _from_serpapi.add(key)
    return options


def _search_uncached(origin: str, destination: str, flight_date: date,
                      return_date: Optional[date]) -> list[FlightOption]:
    provider = config.flight_provider()

    if provider != "fast_flights":
        return _search_serpapi(origin, destination, flight_date, return_date)

    if return_date is not None:
        print(f"[flight_provider] round-trip {origin}->{destination} on {flight_date}: "
              "fast-flights has no return-leg resolution yet, using SerpApi for this search.")
        return _search_serpapi(origin, destination, flight_date, return_date)

    try:
        return _search_fast_flights(origin, destination, flight_date)
    except fast_flights_client.FastFlightsError as exc:
        print(f"[flight_provider] fast-flights failed for {origin}->{destination} on {flight_date}: "
              f"{exc}. Falling back to SerpApi for this run.")
        return _search_serpapi(origin, destination, flight_date, return_date)
