"""Thin wrapper around Ignav's one-way fare search.

Docs: https://ignav.com/docs/one-way

The first 1,000 successful requests are free, once per account (they don't
renew). Failed requests aren't billed.
"""
from datetime import date

import requests

from . import config
from .serpapi_client import FlightOption  # same shape callers already rely on

IGNAV_URL = "https://ignav.com/api/fares/one-way"

# Set once the key is rejected or out of quota: every later call in this run
# would fail the same way.
_disabled = False


class IgnavError(RuntimeError):
    pass


def is_available() -> bool:
    return bool(config.ignav_api_key()) and not _disabled


def _parse_flights(payload: dict) -> list[FlightOption]:
    options: list[FlightOption] = []
    for entry in payload.get("itineraries") or []:
        price = entry.get("price") or {}
        outbound = entry.get("outbound") or {}
        legs = outbound.get("segments") or []
        if not legs or not price.get("amount") or price.get("currency") != "VND":
            continue
        # Any excluded carrier on any leg drops the whole option — see
        # config.excluded_airlines.
        names = [outbound.get("carrier")]
        for leg in legs:
            names += [leg.get("marketing_carrier_name"), leg.get("operating_carrier_name")]
        if any(config.is_excluded_airline(name) for name in names):
            continue
        first_leg, last_leg = legs[0], legs[-1]
        options.append(
            FlightOption(
                price=int(price["amount"]),
                airline=first_leg.get("marketing_carrier_name") or outbound.get("carrier") or "?",
                # "YYYY-MM-DDTHH:MM:SS" -> "YYYY-MM-DD HH:MM", as SerpApi
                departure_time=first_leg["departure_time_local"][:16].replace("T", " "),
                arrival_time=last_leg["arrival_time_local"][:16].replace("T", " "),
                duration_minutes=outbound.get("duration_minutes"),
            )
        )
    return options


def search_flights(origin: str, destination: str, flight_date: date) -> list[FlightOption]:
    """One-way search. Returns an empty list if there are no fares for that
    date; raises IgnavError on any failure so the caller can fall back.
    """
    global _disabled
    context = f"{origin}->{destination} on {flight_date}"
    try:
        resp = requests.post(
            IGNAV_URL,
            headers={"X-Api-Key": config.ignav_api_key()},
            json={
                "origin": origin,
                "destination": destination,
                "departure_date": flight_date.isoformat(),
                "market": "VN",  # prices in VND
            },
            timeout=45,
        )
        payload = resp.json()
    except (requests.RequestException, ValueError) as exc:
        raise IgnavError(f"Ignav request failed for {context}: {type(exc).__name__}") from None

    if not resp.ok:
        if resp.status_code in (401, 402, 403, 429):
            _disabled = True
        error = payload.get("error") if isinstance(payload, dict) else None
        detail = f"{error.get('code')}: {error.get('message')}" if isinstance(error, dict) else "no details"
        raise IgnavError(f"Ignav HTTP {resp.status_code} for {context}: {detail}")
    try:
        return _parse_flights(payload)
    except (AttributeError, KeyError, TypeError) as exc:
        raise IgnavError(f"Ignav response unreadable for {context}: {type(exc).__name__}: {exc}") from exc
