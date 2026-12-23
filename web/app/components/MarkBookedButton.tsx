"use client";

import { useRouter } from "next/navigation";
import { startTransition, useState } from "react";
import { flightDateLabel, tripAlternatives } from "@/lib/dashboardView";
import type { RouteDoc } from "@/lib/types";
import { useDashboard } from "./Dashboard";
import Modal from "./Modal";
import { useToast } from "./ToastProvider";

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
        className="button-secondary"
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
        {alternatives.length > 0 && (
          <>
            <p>Xoá luôn các chặng cùng chuyến (kèm lịch sử giá, không hoàn tác được). Bỏ tick chặng muốn giữ:</p>
            <div className="modal-options booked-alternatives">
              {alternatives.map((r) => (
                <label key={r.id}>
                  <input
                    type="checkbox"
                    checked={!kept.has(r.id)}
                    disabled={pending}
                    onChange={(e) =>
                      setKept((prev) => {
                        const next = new Set(prev);
                        if (e.target.checked) next.delete(r.id);
                        else next.add(r.id);
                        return next;
                      })
                    }
                  />
                  {r.origin} → {r.destination}, {flightDateLabel(r)}
                  {r.event_id && " (từ sự kiện)"}
                </label>
              ))}
            </div>
          </>
        )}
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
