"""Thin wrapper around the fast-flights library, which scrapes Google
Flights directly (no paid API in front of it). This is the primary provider
per config.flight_provider(); flight_provider.py holds the selection/
fallback logic that decides when to use this module vs serpapi_client.

Docs: https://github.com/AWeirdDev/flights

KNOWN LIMITATIONS (flag if hit in production, do not silently work around):
- No official rate limit or SLA. Google may throttle or block requests from
  a given IP, and GitHub Actions runners share a small IP pool, so this is
  more likely to get blocked than a residential/paid-proxy IP would be.
- Scrapes Google Flights' page markup directly; if Google changes it,
  parsing can start failing with no advance warning. Any failure here
  raises FastFlightsError, which flight_provider.py catches and falls back
  to SerpApi for that run.
- Round-trip: a single query already returns a combined round-trip price,
  but unlike SerpApi's two-step departure_token flow, the library exposes
  no second step to resolve which specific return-leg flight (airline,
  departure time) that price corresponds to. Since round-trip isn't live in
  production yet, search_flights here only supports one-way; passing a
  return_date raises FastFlightsRoundTripUnsupported so
  flight_provider.py can route those searches to SerpApi instead, keeping
  return_airline/return_departure_time fully populated whenever round-trip
  does ship.
"""
import json
from datetime import date
from typing import Optional

from fast_flights import FlightQuery, FlightsNotFound, create_filter, fetch_flights_html
from fast_flights.parser import parse_js
from selectolax.lexbor import LexborHTMLParser

from . import config
from .serpapi_client import FlightOption  # same shape callers already rely on


class FastFlightsError(RuntimeError):
    pass


class FastFlightsParseError(FastFlightsError):
    """Google did answer with flight data, but in a shape we can't read.
    Says nothing about being blocked, and an immediate retry won't help.
    """


class FastFlightsRoundTripUnsupported(RuntimeError):
    pass


def _parse_page(html: str):
    """Replaces fast_flights.parser.parse, which has two problems (3.1.0):
      - one itinerary without a price (Google shows "price unavailable",
        e.g. VietJet on HAN->VCA) crashes the whole page with "list index
        out of range", losing every other airline's fare with it;
      - it reads only the "other flights" list and ignores "top flights".
    Merges both lists, drops unpriced entries, then lets the library's own
    parse_js build the result.
    """
    tree = LexborHTMLParser(html)
    script = tree.css_first(r"script.ds\:1")
    if script is None:
        # Consent page, captcha or block. The title tells which one.
        title = tree.css_first("title")
        raise FastFlightsError(
            f"no flight data in page (title: {title.text().strip()[:80] if title else None!r}, {len(html)} chars)"
        )

    js = script.text()
    try:
        data = js.split("data:", 1)[1].rsplit(",", 1)[0]
        if data.endswith("errorHasStatus: true"):
            raise FlightsNotFound("no flights found; received error")
        payload = json.loads(data)
        entries = [entry for bucket in payload[2:4] for entry in ((bucket or [None])[0] or [])]
        if not entries:
            # Normal page, zero flights. Seen from GitHub runners alongside
            # "Verifying..." pages for routes that do have flights, so it
            # can't be trusted to mean "nothing flies that day".
            raise FastFlightsError("page loaded but its flight list is empty")
        # entry[1][0] is [None, price], or empty when there is no price.
        priced = [e for e in entries if len(e[1][0] or []) > 1 and e[1][0][1] is not None]
        if len(priced) < len(entries):
            print(f"[fast_flights] ignored {len(entries) - len(priced)} of {len(entries)} flight(s) without a price")
        if not priced:
            return []
        payload[3] = [priced]
        return parse_js(f"data:{json.dumps(payload)}, sideChannel: {{}}")
    except (IndexError, KeyError, TypeError, ValueError) as exc:
        raise FastFlightsParseError(f"unreadable flight data ({type(exc).__name__}: {exc})") from exc


def _format_datetime(simple_datetime) -> str:
    """simple_datetime is a fast_flights.model.SimpleDatetime: date=(Y, M, D),
    time=(H,) or (H, M). Both the minute (a trailing element simply omitted
    on the hour, e.g. time=(5,) for 05:00) and, observed in practice, an
    on-the-hour component of exactly midnight (time=(None, 25) for 00:25)
    can come back missing or None rather than 0 — Google's underlying
    payload appears to represent a literal 0 that way in some slots.
    Formats to "YYYY-MM-DD HH:MM" to match SerpApi's convention, which
    time_windows.py and downstream comparisons rely on.
    """
    year, month, day = simple_datetime.date
    hour = simple_datetime.time[0] if simple_datetime.time and simple_datetime.time[0] is not None else 0
    minute = simple_datetime.time[1] if len(simple_datetime.time) > 1 and simple_datetime.time[1] is not None else 0
    return f"{year:04d}-{month:02d}-{day:02d} {hour:02d}:{minute:02d}"


def _parse_flights(results) -> list[FlightOption]:
    options: list[FlightOption] = []
    for entry in results:
        legs = entry.flights
        if not legs:
            continue
        # Any excluded carrier on the itinerary (incl. codeshare/connections)
        # drops the whole option — see config.excluded_airlines.
        if any(config.is_excluded_airline(a) for a in (entry.airlines or [])):
            continue
        first_leg, last_leg = legs[0], legs[-1]
        durations = [leg.duration for leg in legs if leg.duration is not None]
        options.append(
            FlightOption(
                price=int(entry.price),
                airline=entry.airlines[0] if entry.airlines else "?",
                departure_time=_format_datetime(first_leg.departure),
                arrival_time=_format_datetime(last_leg.arrival),
                # Sum of leg durations only — excludes layover time between
                # connections, unlike SerpApi's total_duration which covers
                # the whole itinerary. Not currently read by any caller
                # (see FlightOption), so the approximation is harmless.
                duration_minutes=sum(durations) if durations else None,
            )
        )
    return options


def search_flights(origin: str, destination: str, flight_date: date,
                    return_date: Optional[date] = None) -> list[FlightOption]:
    """One-way search only — see module docstring for why round-trip isn't
    implemented here. Raises FastFlightsRoundTripUnsupported if return_date
    is given.

    Raises FastFlightsError on any scrape failure (site structure changed,
    blocked, network error, etc.) rather than returning a misleadingly
    empty/wrong result — callers should catch this and fall back to
    SerpApi. A page with no flights at all counts as a failure too (see
    _parse_page). Returns an empty list only when Google explicitly reports
    no flights, or lists flights but none with a price.
    """
    if return_date is not None:
        raise FastFlightsRoundTripUnsupported(
            f"fast-flights has no return-leg resolution for {origin}->{destination} "
            f"(round-trip {flight_date} / {return_date}); route to SerpApi instead"
        )

    try:
        query = create_filter(
            flights=[FlightQuery(date=flight_date.isoformat(), from_airport=origin, to_airport=destination)],
            trip="one-way",
            seat="economy",
            currency="VND",
            language="vi",
        )
        results = _parse_page(fetch_flights_html(query))
    except FlightsNotFound:
        return []
    except FastFlightsError:
        raise
    except Exception as exc:
        raise FastFlightsError(
            f"fast-flights search failed for {origin}->{destination} on {flight_date}: {exc}"
        ) from exc

    return _parse_flights(results)
