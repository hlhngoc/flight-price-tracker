"""Provider-selection layer for flight price fetching. route_tracking.py
calls search_flights here instead of talking to fast_flights_client or
serpapi_client directly, so the active-provider choice (config.
flight_provider) and its fallback behavior live in exactly one place.

SerpApi runs underneath even when fast_flights is the configured provider,
in two cases:
  - round-trip searches: fast_flights_client has no return-leg resolution
    (see its module docstring), so these always go to SerpApi.
  - any search where fast-flights raises (site structure changed, blocked,
    network error, etc.) even after one free retry, and Ignav can't answer
    either (no IGNAV_API_KEY, quota used up, error) — within the run budget
    enforced by serpapi_client.

So a one-way search tries fast-flights, then Ignav, then SerpApi. The last
two have limited free quotas and are used at most once a day per route (see
skip_quota_for).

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

from . import config, fast_flights_client, ignav_client, serpapi_client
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
# Keys answered by Ignav or SerpApi. Both serve identical queries from their
# own cache for a while, so re-asking can't return anything new.
_from_api: set[_SearchKey] = set()
_consecutive_failures = 0
# Searches that must not spend quota in this run. See skip_quota_for.
_quota_exempt: set[_SearchKey] = set()


class RecentlyPricedError(RuntimeError):
    """The free source failed, and this search already has a recent price."""


def skip_quota_for(searches: set[tuple[str, str, date]]) -> None:
    """Declares one-way searches priced recently enough that, if fast-flights
    fails, they should wait for a later run rather than spend quota.
    """
    _quota_exempt.clear()
    _quota_exempt.update((o, d, day, None) for o, d, day in searches)


def _search_with_quota(origin: str, destination: str, flight_date: date) -> list[FlightOption]:
    """One-way fallback chain once fast-flights has failed."""
    key = (origin, destination, flight_date, None)
    if key in _quota_exempt:
        raise RecentlyPricedError(f"{origin}->{destination} on {flight_date} already has a recent price")
    if ignav_client.is_available():
        try:
            options = ignav_client.search_flights(origin, destination, flight_date)
            _from_api.add(key)
            return options
        except ignav_client.IgnavError as exc:
            print(f"[flight_provider] {exc}. Falling back to SerpApi.")
    return _search_serpapi(origin, destination, flight_date, None)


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
    return (origin, destination, flight_date, return_date) not in _from_api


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
    options = serpapi_client.search_flights(origin, destination, flight_date, return_date)
    _from_api.add((origin, destination, flight_date, return_date))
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
              f"{exc}. Trying the quota-limited sources.")
        return _search_with_quota(origin, destination, flight_date)
