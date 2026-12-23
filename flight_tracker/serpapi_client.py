"""Thin wrapper around SerpApi's Google Flights engine.

Docs: https://serpapi.com/google-flights-api
"""
import math
from dataclasses import dataclass
from datetime import date
from typing import Optional

import requests

from . import config, time_windows, timeutils

SERPAPI_URL = "https://serpapi.com/search"
# Free endpoint — calling it doesn't count toward the monthly quota.
SERPAPI_ACCOUNT_URL = "https://serpapi.com/account.json"

# Quota pacing: each run may only spend its share of what's left until the
# plan renews, so one bad week of fast-flights failures can't drain the whole
# month. Unspent share rolls over automatically, since the budget is
# recomputed from the live balance on every run.
RUNS_PER_DAY = 2  # keep in sync with the schedule in price-check.yml
MIN_RUN_BUDGET = 2  # enough for one full bundle verification (2 searches)
DEFAULT_RUN_BUDGET = 4  # used only when the account endpoint is unreachable
DEFAULT_DAYS_TO_RENEWAL = 30  # used only when the renewal date is missing

# Searches this process may still make. None = not computed yet; computed
# lazily so a run that never needs SerpApi never contacts it.
_run_budget: Optional[int] = None


class SerpApiError(RuntimeError):
    pass


class SerpApiQuotaError(SerpApiError):
    """No search was made: the monthly quota, the hourly limit or this run's
    share of the quota is used up. Retrying within the same run is pointless.
    """


def _compute_run_budget() -> int:
    try:
        resp = requests.get(SERPAPI_ACCOUNT_URL, params={"api_key": config.serpapi_key()}, timeout=15)
        account = resp.json() if resp.ok else {}
        left = int(account["total_searches_left"])
    except (requests.RequestException, ValueError, KeyError, TypeError):
        print(f"[serpapi] could not read remaining quota, capping this run at {DEFAULT_RUN_BUDGET} searches")
        return DEFAULT_RUN_BUDGET

    try:
        renewal = date.fromisoformat(str(account.get("plan_renewal_date"))[:10])
        days_left = max((renewal - timeutils.vn_today()).days, 1)
    except ValueError:
        days_left = DEFAULT_DAYS_TO_RENEWAL
    share = math.ceil(left / (days_left * RUNS_PER_DAY))
    budget = min(left, max(share, MIN_RUN_BUDGET))
    print(f"[serpapi] {left} searches left, ~{days_left}d to renewal -> up to {budget} for this run")
    return budget


def remaining_budget() -> int:
    global _run_budget
    if _run_budget is None:
        _run_budget = _compute_run_budget()
    return _run_budget


def _request(params: dict, context: str) -> dict:
    """Single entry point for every paid search: enforces the run budget,
    stops all further calls after a 429, and keeps the api_key (part of the
    URL in requests' own error messages) out of the logs.
    """
    global _run_budget
    if remaining_budget() <= 0:
        raise SerpApiQuotaError(f"SerpApi budget used up, skipped search for {context}")

    try:
        resp = requests.get(SERPAPI_URL, params={**params, "api_key": config.serpapi_key()}, timeout=30)
    except requests.RequestException as exc:
        raise SerpApiError(f"SerpApi request failed for {context}: {type(exc).__name__}") from None

    try:
        payload = resp.json()
    except ValueError:
        payload = {}
    error = payload.get("error")

    if resp.status_code == 429:
        _run_budget = 0
        raise SerpApiQuotaError(f"SerpApi quota/rate limit hit for {context}: {error or 'HTTP 429'}")
    if not resp.ok:
        raise SerpApiError(f"SerpApi HTTP {resp.status_code} for {context}: {error or 'no details'}")

    # Only successful searches are billed, and empty ones count as successful.
    status = (payload.get("search_metadata") or {}).get("status")
    if status != "Error":
        _run_budget = remaining_budget() - 1
    if error:
        if "returned any results" in error:
            return {}
        raise SerpApiError(f"SerpApi error for {context}: {error}")
    return payload


@dataclass
class FlightOption:
    price: int
    airline: str
    departure_time: str   # "YYYY-MM-DD HH:MM"
    arrival_time: str     # "YYYY-MM-DD HH:MM"
    duration_minutes: Optional[int]
    # Only present on round-trip (type=1) outbound-leg entries — pass it to
    # fetch_return_leg to get the matching return-leg options + the final
    # combined round-trip price for that specific outbound option. Always
    # None for one-way (type=2) results.
    departure_token: Optional[str] = None
    # IATA codes, set by SerpApi only — tells apart the routes covered by one
    # multi-airport search (see flight_provider.group_routes).
    origin: Optional[str] = None
    destination: Optional[str] = None


def _parse_flights(payload: dict) -> list[FlightOption]:
    options: list[FlightOption] = []
    for bucket in ("best_flights", "other_flights"):
        for entry in payload.get(bucket, []):
            legs = entry.get("flights") or []
            if not legs or "price" not in entry:
                continue
            # Any excluded carrier on any leg drops the whole option — see
            # config.excluded_airlines. Applies to return legs too, since
            # fetch_return_leg parses through here.
            if any(config.is_excluded_airline(leg.get("airline")) for leg in legs):
                continue
            first_leg, last_leg = legs[0], legs[-1]
            options.append(
                FlightOption(
                    price=int(entry["price"]),
                    airline=first_leg.get("airline", "?"),
                    departure_time=first_leg.get("departure_airport", {}).get("time", ""),
                    arrival_time=last_leg.get("arrival_airport", {}).get("time", ""),
                    duration_minutes=entry.get("total_duration"),
                    departure_token=entry.get("departure_token"),
                    origin=first_leg.get("departure_airport", {}).get("id"),
                    destination=last_leg.get("arrival_airport", {}).get("id"),
                )
            )
    return options


def search_flights(origin: str, destination: str, flight_date: date,
                    return_date: Optional[date] = None) -> list[FlightOption]:
    """Search for the cheapest options on a given outbound date — one-way
    by default, or round-trip (outbound leg only) when return_date is
    given. For round trip, each returned option's `price` is not yet the
    final combined price and its `departure_token` must be passed to
    fetch_return_leg to resolve the actual return leg + final price (see
    that function's docstring).

    origin/destination may each be several comma-separated IATA codes, which
    still costs a single search.

    Returns an empty list if SerpApi has nothing for that date (rather than
    raising) so callers can decide whether to skip vs. hard-fail.
    """
    params = {
        "engine": "google_flights",
        "departure_id": origin,
        "arrival_id": destination,
        "outbound_date": flight_date.isoformat(),
        "type": "1" if return_date else "2",  # 1 = round trip, 2 = one-way
        "currency": "VND",
        "hl": "vi",
        "gl": "vn",
    }
    if return_date:
        params["return_date"] = return_date.isoformat()
    if "," in origin or "," in destination:
        # Several routes share this result list, so ask for the full one.
        params["show_hidden"] = "true"
    return _parse_flights(_request(params, f"{origin}->{destination} on {flight_date}"))


def fetch_return_leg(origin: str, destination: str, outbound_date: date, return_date: date,
                      departure_token: str) -> list[FlightOption]:
    """Second call in the round-trip flow: given a departure_token from one
    of search_flights' round-trip outbound options, fetches the matching
    return-leg options for that specific outbound choice. Each returned
    option's `departure_time`/`airline` describe the RETURN leg, and
    `price` is now the final combined round-trip price for outbound+this
    return option — not the outbound-only price search_flights returned.

    Returns an empty list if SerpApi has nothing for this token (rather
    than raising), same convention as search_flights.
    """
    params = {
        "engine": "google_flights",
        "departure_id": origin,
        "arrival_id": destination,
        "outbound_date": outbound_date.isoformat(),
        "return_date": return_date.isoformat(),
        "type": "1",
        "departure_token": departure_token,
        "currency": "VND",
        "hl": "vi",
        "gl": "vn",
    }
    context = f"return leg of {origin}->{destination} ({outbound_date} / {return_date})"
    return _parse_flights(_request(params, context))


def _pick_distinct_airlines(options: list[FlightOption], max_results: int) -> list[FlightOption]:
    picked: list[FlightOption] = []
    seen_airlines: set[str] = set()
    for opt in sorted(options, key=lambda o: o.price):
        if opt.airline in seen_airlines:
            continue
        picked.append(opt)
        seen_airlines.add(opt.airline)
        if len(picked) >= max_results:
            break
    return picked


# When nothing departs inside the preferred window, flights up to this many
# minutes further out than the very closest one still count as "nearest" —
# so a 90k-cheaper flight 30 min later isn't ignored for being 2nd-closest.
NEAREST_SLACK_MINUTES = 60


def cheapest_distinct_airlines(
    options: list[FlightOption],
    preferred_window: Optional[tuple[int, int]] = None,
    max_results: int = 2,
) -> tuple[list[FlightOption], bool]:
    """Returns (picked_options, matched_preferred_window).

    picked_options holds up to `max_results` options, price-ascending, each
    from a different airline. Which airlines come out cheapest isn't fixed
    — it's whatever SerpApi returns lowest on a given check, so this can
    vary from one check to the next. A single-airline response yields a
    single-element list rather than erroring.

    If `preferred_window` (start_hour, end_hour) is given, options are
    first filtered to those departing inside it, and the selection above
    runs on that filtered set instead — matched_preferred_window is True.
    If nothing departs inside the window at this check, falls back to the
    flights departing NEAREST to the window (those within NEAREST_SLACK_
    MINUTES of the closest one), cheapest first, and matched_preferred_
    window is False, so callers can flag that this result is outside the
    route's actual preference. (Previously it fell back to the cheapest
    flight at any hour, which could be a 6am flight for an evening window.) With no preferred_window, behaves exactly as before and
    matched_preferred_window is always True.
    """
    if preferred_window is None:
        return _pick_distinct_airlines(options, max_results), True

    in_window = [o for o in options if time_windows.is_within_window(o.departure_time, preferred_window)]
    if in_window:
        return _pick_distinct_airlines(in_window, max_results), True

    distances = [(time_windows.minutes_outside_window(o.departure_time, preferred_window), o) for o in options]
    known = [(d, o) for d, o in distances if d is not None]
    if not known:
        return _pick_distinct_airlines(options, max_results), False
    nearest = min(d for d, _ in known)
    near_window = [o for d, o in known if d <= nearest + NEAREST_SLACK_MINUTES]
    return _pick_distinct_airlines(near_window, max_results), False
