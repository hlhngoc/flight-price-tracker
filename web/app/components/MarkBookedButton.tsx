"use client";

import { useRouter } from "next/navigation";
import { startTransition, useRef, useState, type FormEvent } from "react";
import { resolveAirportCode } from "@/lib/airports";
import { flightDateLabel, tripAlternatives } from "@/lib/dashboardView";
import { vnToday } from "@/lib/dateFormat";
import type { RouteDoc } from "@/lib/types";
import { useDashboard } from "./Dashboard";
import Modal from "./Modal";
import { useToast } from "./ToastProvider";

// Checklist of what gets deleted along with a booking. Everything is ticked
// by default; `kept` holds the ids the user unticked.
function AlternativesPicker({
  routes,
  kept,
  onChange,
  disabled,
}: {
  routes: RouteDoc[];
  kept: Set<string>;
  onChange: (kept: Set<string>) => void;
  disabled: boolean;
}) {
  if (routes.length === 0) return null;
  return (
    <>
      <p>Xoá luôn các chặng cùng chuyến (kèm lịch sử giá, không hoàn tác được). Bỏ tick chặng muốn giữ:</p>
      <div className="modal-options booked-alternatives">
        {routes.map((r) => (
          <label key={r.id}>
            <input
              type="checkbox"
              checked={!kept.has(r.id)}
              disabled={disabled}
              onChange={(e) => {
                const next = new Set(kept);
                if (e.target.checked) next.delete(r.id);
                else next.add(r.id);
                onChange(next);
              }}
            />
            {r.origin} → {r.destination}, {flightDateLabel(r)}
            {r.event_id && " (từ sự kiện)"}
          </label>
        ))}
      </div>
    </>
  );
}

// For a ticket that isn't one of the tracked routes (other date, other
// airport, bought elsewhere): records it as a booked route, then clears the
// tracked candidates for that trip the same way MarkBookedButton does.
export function BookOtherButton() {
  const router = useRouter();
  const dashboard = useDashboard();
  const { showToast } = useToast();
  const [open, setOpen] = useState(false);
  const [origin, setOrigin] = useState("");
  const [destination, setDestination] = useState("");
  const [date, setDate] = useState("");
  const [kept, setKept] = useState<Set<string>>(() => new Set());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Route created by an attempt whose second request failed; reused on retry
  // because the API won't return an id for a route that already exists.
  const created = useRef<{ key: string; id: string } | null>(null);

  const all = dashboard?.routes ?? [];
  let flight: { origin: string; destination: string } | null = null;
  try {
    if (origin && destination) flight = { origin: resolveAirportCode(origin), destination: resolveAirportCode(destination) };
  } catch {
    // Still typing, or unknown city — reported on submit.
  }
  const existing =
    flight &&
    all.find(
      (r) =>
        r.origin === flight.origin && r.destination === flight.destination && r.flight_date === date && !r.return_date
    );
  const alternatives =
    flight && date
      ? tripAlternatives({ id: existing?.id ?? "", ...flight, flight_date: date, target_date_offset_days: 0 }, all)
      : [];
  const toDelete = alternatives.filter((r) => !kept.has(r.id)).map((r) => r.id);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    let from: string;
    let to: string;
    try {
      from = resolveAirportCode(origin);
      to = resolveAirportCode(destination);
    } catch (err) {
      setError((err as Error).message);
      return;
    }
    if (from === to) {
      setError("Điểm đi và điểm đến đang trùng nhau.");
      return;
    }
    setPending(true);
    try {
      const key = `${from}-${to}-${date}`;
      let id = existing?.id ?? (created.current?.key === key ? created.current.id : undefined);
      if (!id) {
        const resp = await fetch("/api/routes", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ origin: from, destination: to, targetDate: date, rangeBefore: 0, rangeAfter: 0 }),
        });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.error);
        id = data.routeIds[0] as string | undefined;
        if (!id) throw new Error("Chặng này đã có trong danh sách. Tải lại trang rồi thử lại.");
        created.current = { key, id };
      }
      const resp = await fetch(`/api/routes/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "booked", delete_route_ids: toDelete }),
      });
      if (!resp.ok) throw new Error("Chưa đánh dấu được là đã đặt, bấm lại lần nữa.");
      created.current = null;
      setOpen(false);
      dashboard?.hide(toDelete);
      showToast(toDelete.length > 0 ? `Đã lưu vé, xoá ${toDelete.length} chặng khác` : "Đã lưu vé");
      startTransition(() => router.refresh());
    } catch (err) {
      const message = (err as Error).message;
      setError(err instanceof TypeError || !message ? "Không kết nối được máy chủ, thử lại sau." : message);
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <button
        className="button-secondary"
        type="button"
        onClick={() => {
          setOrigin("");
          setDestination("");
          setDate("");
          setKept(new Set());
          setError(null);
          setOpen(true);
        }}
      >
        ✓ Đã đặt vé khác
      </button>
      <Modal open={open} onClose={() => !pending && setOpen(false)} title="Đã đặt vé khác">
        <p>Nhập vé đã mua, kể cả khi web không theo dõi chặng hay ngày đó.</p>
        <form className="stack" onSubmit={onSubmit} onChange={() => setError(null)}>
          <div className="field-row">
            <label>
              Điểm đi
              <input placeholder="Hà Nội" value={origin} onChange={(e) => setOrigin(e.target.value)} required />
            </label>
            <label>
              Điểm đến
              <input placeholder="Cần Thơ" value={destination} onChange={(e) => setDestination(e.target.value)} required />
            </label>
          </div>
          <label>
            Ngày bay
            <input type="date" min={vnToday()} value={date} onChange={(e) => setDate(e.target.value)} required />
          </label>
          <div>
            <AlternativesPicker routes={alternatives} kept={kept} onChange={setKept} disabled={pending} />
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <div className="modal-actions">
              <button className="button-secondary" type="button" disabled={pending} onClick={() => setOpen(false)}>
                Huỷ
              </button>
              <button type="submit" disabled={pending} aria-busy={pending}>
                {toDelete.length > 0 ? `Lưu vé, xoá ${toDelete.length} chặng` : "Lưu vé"}
              </button>
            </div>
          </div>
        </form>
      </Modal>
    </>
  );
}

// Marks a route as booked and, in the same step, offers to delete the other
// candidates for that trip (see tripAlternatives). Everything to be deleted
// is listed and can be unticked first, since deletion can't be undone.
export default function MarkBookedButton({ route }: { route: RouteDoc }) {
  const router = useRouter();
  const dashboard = useDashboard();
  const { showToast } = useToast();
  const [pending, setPending] = useState(false);
  const [open, setOpen] = useState(false);
  const [kept, setKept] = useState<Set<string>>(() => new Set());

  const alternatives = tripAlternatives(route, dashboard?.routes ?? []);
  const toDelete = alternatives.filter((r) => !kept.has(r.id)).map((r) => r.id);

  async function patch(body: object, doneMessage: string, hideIds: string[] = []) {
    setPending(true);
    try {
      const resp = await fetch(`/api/routes/${route.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!resp.ok) throw new Error(String(resp.status));
      setOpen(false);
      dashboard?.hide(hideIds);
      showToast(doneMessage);
      startTransition(() => router.refresh());
    } catch {
      showToast("Không cập nhật được trạng thái route.", "error");
    } finally {
      setPending(false);
    }
  }

  if (route.status === "booked") {
    return (
      <button
        className="button-link"
        type="button"
        disabled={pending}
        onClick={() => patch({ status: "tracking" }, "Đã theo dõi lại chặng này")}
      >
        {pending ? "..." : "Bỏ đánh dấu đã đặt"}
      </button>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setKept(new Set());
          setOpen(true);
        }}
      >
        ✓ Đã đặt vé
      </button>
      <Modal open={open} onClose={() => !pending && setOpen(false)} title="Đã đặt vé chặng này?">
        <p>
          <strong>
            {route.origin} → {route.destination}, {flightDateLabel(route)}
          </strong>{" "}
          sẽ ngừng theo dõi giá.
        </p>
        <AlternativesPicker routes={alternatives} kept={kept} onChange={setKept} disabled={pending} />
        <div className="modal-actions">
          <button className="button-secondary" type="button" disabled={pending} onClick={() => setOpen(false)}>
            Huỷ
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={() =>
              patch(
                { status: "booked", delete_route_ids: toDelete },
                toDelete.length > 0 ? `Đã đặt vé, xoá ${toDelete.length} chặng khác` : "Đã đặt vé",
                toDelete
              )
            }
          >
            {pending ? "..." : toDelete.length > 0 ? `Đã đặt, xoá ${toDelete.length} chặng` : "Đã đặt"}
          </button>
        </div>
      </Modal>
    </>
  );
}
