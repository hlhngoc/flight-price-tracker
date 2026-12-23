import { NextRequest, NextResponse } from "next/server";
import { resolveAirportCode } from "@/lib/airports";
import {
  bookRoute,
  deleteEventAndRoutes,
  deleteRoute,
  findMatchingRoute,
  getRoute,
  listRoutes,
  setRouteStatus,
  updateRoute,
} from "@/lib/firestore";
import { tripAlternatives } from "@/lib/dashboardView";
import { isValidTimeWindow } from "@/lib/timeWindows";
import type { RouteStatus } from "@/lib/types";

export const runtime = "nodejs";

const VALID_STATUSES: RouteStatus[] = ["tracking", "booked", "expired"];

interface RoutePatchBody {
  status?: string;
  delete_route_ids?: string[]; // only with status "booked" — other candidates for the same trip to drop
  origin?: string;
  destination?: string;
  flight_date?: string | null;
  target_date_offset_days?: number;
  preferred_time_window?: string | null;
  return_date?: string | null; // "YYYY-MM-DD", null = one-way — the only field editable on an event-linked route
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const route = await getRoute(id);
  if (!route) {
    return NextResponse.json({ error: "Route not found" }, { status: 404 });
  }

  let body: RoutePatchBody;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (body.status !== undefined) {
    if (!VALID_STATUSES.includes(body.status as RouteStatus)) {
      return NextResponse.json({ error: "Invalid status" }, { status: 400 });
    }
    if (body.delete_route_ids !== undefined) {
      if (body.status !== "booked" || !Array.isArray(body.delete_route_ids)) {
        return NextResponse.json({ error: "delete_route_ids chỉ dùng khi đánh dấu đã đặt vé." }, { status: 400 });
      }
      // Re-derived here rather than trusting the ids, so this can only ever
      // delete routes the confirmation dialog would have listed. Ids already
      // gone are ignored.
      const requested = new Set(body.delete_route_ids);
      const others = tripAlternatives(route, await listRoutes()).filter((r) => requested.has(r.id));
      await bookRoute(id, others);
    } else {
      await setRouteStatus(id, body.status as RouteStatus);
    }
  }

  const hasStructuralFieldEdit =
    body.origin !== undefined ||
    body.destination !== undefined ||
    body.flight_date !== undefined ||
    body.target_date_offset_days !== undefined ||
    body.preferred_time_window !== undefined;
  const hasReturnDateEdit = body.return_date !== undefined;

  if (!hasStructuralFieldEdit && !hasReturnDateEdit) {
    if (body.status === undefined) {
      return NextResponse.json({ error: "No fields to update" }, { status: 400 });
    }
    return NextResponse.json({ ok: true });
  }

  if (body.preferred_time_window && !isValidTimeWindow(body.preferred_time_window)) {
    return NextResponse.json({ error: "Khung giờ mong muốn không hợp lệ." }, { status: 400 });
  }

  let origin = route.origin;
  let destination = route.destination;
  try {
    if (body.origin) origin = resolveAirportCode(body.origin);
    if (body.destination) destination = resolveAirportCode(body.destination);
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }

  const flightDate = body.flight_date !== undefined ? body.flight_date : route.flight_date;
  const targetDateOffsetDays =
    body.target_date_offset_days !== undefined ? body.target_date_offset_days : route.target_date_offset_days;
  const preferredTimeWindow =
    body.preferred_time_window !== undefined ? body.preferred_time_window || null : route.preferred_time_window;
  const returnDate = body.return_date !== undefined ? body.return_date : route.return_date ?? null;

  // Event-linked routes are one of the AI's candidate slots for that event —
  // editing origin/destination/date/time-window directly (bypassing the AI)
  // would desync them from the event; those must go through
  // PATCH /api/events/[eventId] instead, which regenerates the whole slot
  // set. return_date is the one exception — it's a purely additive,
  // AI-independent preference, so it's allowed here regardless of event_id.
  // Gated on an actual-VALUE diff rather than "is the key present in the
  // body": a request that re-sends identical structural values (e.g. a
  // form re-serializing its whole state instead of a return_date-only
  // diff) is a no-op on those fields, not an error — presence-based gating
  // would false-reject that case.
  if (route.event_id) {
    const structuralChanged =
      origin !== route.origin ||
      destination !== route.destination ||
      flightDate !== route.flight_date ||
      targetDateOffsetDays !== route.target_date_offset_days ||
      preferredTimeWindow !== route.preferred_time_window;
    if (structuralChanged) {
      return NextResponse.json(
        { error: "Route này thuộc 1 event — sửa qua trang sửa sự kiện." },
        { status: 400 }
      );
    }
  }

  if (returnDate) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(returnDate)) {
      return NextResponse.json({ error: "Ngày về không hợp lệ." }, { status: 400 });
    }
    if (!flightDate) {
      return NextResponse.json(
        { error: "Route dài hạn không có ngày cố định, không hỗ trợ khứ hồi." },
        { status: 400 }
      );
    }
    if (returnDate <= flightDate) {
      return NextResponse.json({ error: "Ngày về phải sau ngày bay." }, { status: 400 });
    }
  }

  // Duplicate guard only applies when the edited route ends up with a
  // concrete flight_date — findMatchingRoute queries an exact flight_date
  // string, so it can never match (and thus never dedupe against) a legacy
  // offset-based route (flight_date: null); editing target_date_offset_days
  // alone has no duplicate check, same as the create flow for those routes.
  // return_date is part of the identity match too, so a one-way and a
  // round-trip route on the same flight_date don't collide.
  if (flightDate) {
    const existing = await findMatchingRoute(origin, destination, flightDate, returnDate, id);
    if (existing) {
      return NextResponse.json(
        { error: "Đã có route khác đang theo dõi đúng chặng và ngày bay này." },
        { status: 409 }
      );
    }
  }

  await updateRoute(id, {
    origin,
    destination,
    flight_date: flightDate,
    target_date_offset_days: targetDateOffsetDays,
    preferred_time_window: preferredTimeWindow,
    return_date: returnDate,
  });

  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // scope: "single" lets the caller opt out of the event cascade below and
  // delete just this one route — only meaningful when the route has an
  // event_id; ignored (there's nothing to opt out of) otherwise. Body is
  // optional so old callers with no body keep the default cascade behavior.
  // Read in parallel with the route lookup to save a round-trip.
  const [route, body] = await Promise.all([
    getRoute(id),
    req.json().catch(() => null) as Promise<{ scope?: string } | null>,
  ]);
  const scope = body?.scope;

  // A route created from an event represents one of the AI's candidate
  // slots for that event — by default, deleting it means the user wants to
  // drop the whole event, not just this slot, so cascade to the event and
  // its other routes too instead of leaving them orphaned. scope: "single"
  // overrides this to delete just the one route.
  if (route?.event_id && scope !== "single") {
    await deleteEventAndRoutes(route.event_id);
  } else {
    await deleteRoute(id);
  }
  return NextResponse.json({ ok: true });
}
