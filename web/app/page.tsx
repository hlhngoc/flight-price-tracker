import Link from "next/link";
import { Suspense } from "react";
import { cityNameForCode } from "@/lib/airports";
import { getPriceSummaryForRoute, listEvents, listRoutes } from "@/lib/firestore";
import { buildEventRow, buildManualRow, effectiveSortDate, isFinished, type MasterListRow, type RouteInfo, type SelectedDetail } from "@/lib/dashboardView";
import { vnToday } from "@/lib/dateFormat";
import type { RouteDoc } from "@/lib/types";
import type { MasterListSection } from "./components/MasterList";
import Dashboard from "./components/Dashboard";
import { DashboardSkeleton } from "./components/AppShell";

export const dynamic = "force-dynamic";

// The header renders at once; the list streams in behind a skeleton while
// Firestore answers.
export default function DashboardPage() {
  return (
    <main className="dashboard-main">
      <div className="page-header">
        <h1 className="brand">
          <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true">
            <path d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5z" />
          </svg>
          Flight Price Tracker
        </h1>
        <div className="actions">
          <Link className="button" href="/add-route">
            + Chặng bay
          </Link>
          <Link className="button button-secondary" href="/add-event">
            + Sự kiện
          </Link>
          <form action="/api/logout" method="post">
            <button className="button-ghost" type="submit">
              Đăng xuất
            </button>
          </form>
        </div>
      </div>
      <Suspense fallback={<DashboardSkeleton />}>
        <DashboardData />
      </Suspense>
    </main>
  );
}

// Selection (?sel=) is resolved client-side in <Dashboard> — every row's
// detail is precomputed here, so tapping a row is a local state change via
// history.pushState instead of a full server re-render + Firestore fan-out.
async function DashboardData() {
  const [allRoutes, allEvents] = await Promise.all([listRoutes(), listEvents()]);
  const today = vnToday();
  const routes = allRoutes.filter((r) => !isFinished(r, today));
  // An event whose routes are all finished is done too. One that never got
  // any (AI pending/failed) stays visible, since it still needs attention.
  const hadRoutes = new Set(allRoutes.map((r) => r.event_id));
  const hasRoutes = new Set(routes.map((r) => r.event_id));
  const events = allEvents.filter((e) => hasRoutes.has(e.id) || !hadRoutes.has(e.id));

  const routeInfoEntries = await Promise.all(
    routes.map(async (r) => {
      const { prices, trend } = await getPriceSummaryForRoute(r.id);
      return [r.id, { route: r, prices, trend }] as const;
    })
  );
  const routeInfoById = new Map<string, RouteInfo>(routeInfoEntries);

  const manualRoutes = routes
    .filter((r) => !r.event_id)
    .sort((a, b) => effectiveSortDate(a).localeCompare(effectiveSortDate(b)));

  const routesByEvent = new Map<string, RouteDoc[]>();
  for (const r of routes) {
    if (!r.event_id) continue;
    if (!routesByEvent.has(r.event_id)) routesByEvent.set(r.event_id, []);
    routesByEvent.get(r.event_id)!.push(r);
  }
  for (const rs of routesByEvent.values()) {
    rs.sort((a, b) => effectiveSortDate(a).localeCompare(effectiveSortDate(b)));
  }

  // One section per leg, so the dates competing for the same trip sit
  // together and their prices can be compared at a glance.
  const rowsByLeg = new Map<string, MasterListRow[]>();
  for (const r of manualRoutes) {
    const leg = `${r.origin}-${r.destination}`;
    if (!rowsByLeg.has(leg)) rowsByLeg.set(leg, []);
    rowsByLeg.get(leg)!.push(buildManualRow(routeInfoById.get(r.id)!));
  }
  const legSections: MasterListSection[] = [...rowsByLeg].map(([leg, rows]) => {
    const tracked = rows.filter((r) => r.kind === "manual" && r.route.status === "tracking" && r.bestPrice !== null);
    const lowest = tracked.length > 1 ? Math.min(...tracked.map((r) => r.bestPrice!)) : null;
    const { originCode, destinationCode } = rows[0];
    return {
      key: leg,
      label: `${cityNameForCode(originCode) ?? originCode} → ${cityNameForCode(destinationCode) ?? destinationCode}`,
      rows: rows.map((r) => ({ ...r, isCheapest: lowest !== null && tracked.includes(r) && r.bestPrice === lowest })),
    };
  });

  const sortedEvents = [...events].sort((a, b) => a.event_name.localeCompare(b.event_name, "vi"));
  const eventSection: MasterListSection = {
    key: "events",
    label: "Sự kiện",
    rows: sortedEvents.map((e) => buildEventRow(e, (routesByEvent.get(e.id) ?? []).map((r) => routeInfoById.get(r.id)!))),
  };

  const sections = [...legSections, eventSection];

  const details: Record<string, SelectedDetail> = {};
  for (const r of manualRoutes) details[r.id] = { kind: "manual", routeInfo: routeInfoById.get(r.id)! };
  for (const e of events) {
    details[e.id] = {
      kind: "event",
      event: e,
      routeInfos: (routesByEvent.get(e.id) ?? []).map((r) => routeInfoById.get(r.id)!),
    };
  }

  return <Dashboard sections={sections} details={details} />;
}
