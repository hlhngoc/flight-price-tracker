"use client";

import { useEffect, useMemo, useState, type PointerEvent } from "react";
import { formatPrice } from "@/lib/dashboardView";
import { formatVnDateTime } from "@/lib/dateFormat";
import type { PriceHistoryPoint } from "@/lib/firestore";

// Line chart of the cheapest price per check for one route. Data is fetched
// lazily from /api/routes/:id/history and cached per route for the life of
// the page, so switching rows back and forth in the Master List stays instant.
const historyCache = new Map<string, Promise<PriceHistoryPoint[]>>();

function loadHistory(routeId: string): Promise<PriceHistoryPoint[]> {
  let p = historyCache.get(routeId);
  if (!p) {
    p = fetch(`/api/routes/${routeId}/history`)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<{ points: PriceHistoryPoint[] }>;
      })
      .then((json) => json.points);
    // Don't cache failures — the next mount retries.
    p.catch(() => historyCache.delete(routeId));
    historyCache.set(routeId, p);
  }
  return p;
}

// viewBox geometry (the SVG scales to the container width)
const W = 320;
const H = 150;
const PAD = { left: 40, right: 10, top: 12, bottom: 22 };

const dayMonthFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Ho_Chi_Minh", day: "2-digit", month: "2-digit" });
const dayMonth = (iso: string) => dayMonthFmt.format(new Date(iso));

function shortPrice(v: number): string {
  if (v >= 1_000_000) return `${(v / 1_000_000).toLocaleString("vi-VN", { maximumFractionDigits: 2 })}tr`;
  return `${Math.round(v / 1000)}k`;
}

function niceTicks(lo: number, hi: number, count = 3): number[] {
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
  const ticks: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-6; v += step) ticks.push(v);
  return ticks;
}

type LoadState = { status: "loading" } | { status: "error" } | { status: "ready"; points: PriceHistoryPoint[] };

export default function PriceHistoryChart({ routeId }: { routeId: string }) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    setHoverIdx(null);
    loadHistory(routeId).then(
      (points) => !cancelled && setState({ status: "ready", points }),
      () => !cancelled && setState({ status: "error" })
    );
    return () => {
      cancelled = true;
    };
  }, [routeId, attempt]);

  const points = state.status === "ready" ? state.points : [];

  const geo = useMemo(() => {
    if (points.length < 2) return null;
    const times = points.map((p) => new Date(p.checked_at).getTime());
    const prices = points.map((p) => p.price);
    const minP = Math.min(...prices);
    const maxP = Math.max(...prices);
    const pad = Math.max((maxP - minP) * 0.15, maxP * 0.03);
    const lo = Math.max(0, minP - pad);
    const hi = maxP + pad;
    const t0 = times[0];
    const t1 = times[times.length - 1];
    const x = (t: number) => PAD.left + ((t - t0) / Math.max(t1 - t0, 1)) * (W - PAD.left - PAD.right);
    const y = (v: number) => PAD.top + (1 - (v - lo) / (hi - lo)) * (H - PAD.top - PAD.bottom);
    const xy = points.map((p, i) => ({ x: x(times[i]), y: y(p.price) }));
    const minIdx = prices.indexOf(minP);
    const maxIdx = prices.indexOf(maxP);
    return {
      xy,
      path: xy.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" "),
      ticks: niceTicks(lo, hi).map((v) => ({ v, y: y(v) })),
      minIdx,
      maxIdx,
    };
  }, [points]);

  if (state.status === "loading") {
    return (
      <div className="price-history" role="status" aria-label="Đang tải lịch sử giá">
        <div className="skeleton skeleton-chart" />
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <div className="price-history price-history-placeholder subtext">
        Không tải được lịch sử giá.{" "}
        <button className="button-link" type="button" onClick={() => setAttempt((n) => n + 1)}>
          Thử lại
        </button>
      </div>
    );
  }
  if (!geo) {
    return (
      <div className="price-history price-history-placeholder subtext">
        Cần ít nhất 2 lần check giá để vẽ biểu đồ.
      </div>
    );
  }

  const first = points[0];
  const last = points[points.length - 1];
  const delta = last.price - first.price;
  const minPt = points[geo.minIdx];
  const maxPt = points[geo.maxIdx];

  function onPointerMove(e: PointerEvent<SVGRectElement>) {
    const rect = e.currentTarget.ownerSVGElement!.getBoundingClientRect();
    const vx = ((e.clientX - rect.left) / rect.width) * W;
    let best = 0;
    for (let i = 1; i < geo!.xy.length; i++) {
      if (Math.abs(geo!.xy[i].x - vx) < Math.abs(geo!.xy[best].x - vx)) best = i;
    }
    setHoverIdx(best);
  }

  const hover = hoverIdx !== null ? { pt: points[hoverIdx], xy: geo.xy[hoverIdx] } : null;
  const hoverLeftPct = hover ? (hover.xy.x / W) * 100 : 0;
  const tooltipShift = hoverLeftPct < 25 ? "0%" : hoverLeftPct > 75 ? "-100%" : "-50%";

  const summary =
    `Lịch sử giá ${points.length} lần check từ ${dayMonth(first.checked_at)} đến ${dayMonth(last.checked_at)}. ` +
    `Hiện tại ${formatPrice(last.price)}, thấp nhất ${formatPrice(minPt.price)}, cao nhất ${formatPrice(maxPt.price)}.`;

  return (
    <div className="price-history">
      <div className="price-history-head">
        <span className="price-history-title">Lịch sử giá</span>
        {delta !== 0 && (
          <span className={`price-history-delta trend-${delta < 0 ? "down" : "up"}`}>
            {delta < 0 ? "↓" : "↑"} {formatPrice(Math.abs(delta))} từ {dayMonth(first.checked_at)}
          </span>
        )}
      </div>
      <div className="price-history-stats subtext">
        Thấp nhất <strong>{formatPrice(minPt.price)}</strong> ({dayMonth(minPt.checked_at)}) · Cao nhất{" "}
        <strong>{formatPrice(maxPt.price)}</strong> ({dayMonth(maxPt.checked_at)})
      </div>

      <div className="price-history-plot">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={summary}>
          {geo.ticks.map((t) => (
            <g key={t.v}>
              <line className="ph-grid" x1={PAD.left} x2={W - PAD.right} y1={t.y} y2={t.y} />
              <text className="ph-axis" x={PAD.left - 6} y={t.y} textAnchor="end" dominantBaseline="middle">
                {shortPrice(t.v)}
              </text>
            </g>
          ))}
          <text className="ph-axis" x={PAD.left} y={H - 6} textAnchor="start">
            {dayMonth(first.checked_at)}
          </text>
          <text className="ph-axis" x={W - PAD.right} y={H - 6} textAnchor="end">
            {dayMonth(last.checked_at)}
          </text>

          <path
            className="ph-area"
            d={`${geo.path} L${geo.xy[geo.xy.length - 1].x.toFixed(1)},${H - PAD.bottom} L${geo.xy[0].x.toFixed(1)},${H - PAD.bottom} Z`}
          />
          <path className="ph-line" d={geo.path} />
          {/* lowest point + latest point get markers; everything else via hover */}
          <circle className="ph-dot ph-dot-min" cx={geo.xy[geo.minIdx].x} cy={geo.xy[geo.minIdx].y} r={4} />
          <circle className="ph-dot" cx={geo.xy[geo.xy.length - 1].x} cy={geo.xy[geo.xy.length - 1].y} r={4} />

          {hover && (
            <g pointerEvents="none">
              <line className="ph-crosshair" x1={hover.xy.x} x2={hover.xy.x} y1={PAD.top} y2={H - PAD.bottom} />
              <circle className="ph-dot" cx={hover.xy.x} cy={hover.xy.y} r={4.5} />
            </g>
          )}

          <rect
            className="ph-hit"
            x={PAD.left}
            y={0}
            width={W - PAD.left - PAD.right}
            height={H}
            onPointerMove={onPointerMove}
            onPointerDown={onPointerMove}
            onPointerLeave={() => setHoverIdx(null)}
          />
        </svg>

        {hover && (
          <div className="ph-tooltip" style={{ left: `${hoverLeftPct}%`, transform: `translateX(${tooltipShift})` }}>
            <div className="ph-tooltip-price">{formatPrice(hover.pt.price)}</div>
            <div className="ph-tooltip-meta">
              {hover.pt.airline ?? "?"} · {formatVnDateTime(hover.pt.checked_at)}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
