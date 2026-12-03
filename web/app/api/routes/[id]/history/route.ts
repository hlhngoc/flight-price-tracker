import { NextRequest, NextResponse } from "next/server";
import { getPriceHistoryForRoute } from "@/lib/firestore";

export const runtime = "nodejs";

// GET /api/routes/:id/history — cheapest price per check, oldest first.
// Fetched lazily by <PriceHistoryChart> so the dashboard's server render
// doesn't pay for a second price_history query per route.
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const points = await getPriceHistoryForRoute(id);
  return NextResponse.json({ points });
}
