"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { useToast } from "@/app/components/ToastProvider";
import TimeWindowPicker from "@/app/components/TimeWindowPicker";

const DEFAULT_RANGE_DAYS = 4;

export default function AddRoutePage() {
  const router = useRouter();
  const { showToast } = useToast();
  const [origin, setOrigin] = useState("");
  const [destination, setDestination] = useState("");
  const [targetDate, setTargetDate] = useState("");
  const [rangeBefore, setRangeBefore] = useState(DEFAULT_RANGE_DAYS);
  const [rangeAfter, setRangeAfter] = useState(DEFAULT_RANGE_DAYS);
  const [isRoundTrip, setIsRoundTrip] = useState(false);
  const [returnDate, setReturnDate] = useState("");
  const [timeWindow, setTimeWindow] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Mirrors the server-side bound in POST /api/routes: the return date must
  // be after the LATEST outbound date the batch will generate
  // (targetDate + rangeAfter), not targetDate itself — otherwise routes
  // near the right edge of the ±range window could get a return date
  // before-or-equal to their own flight_date. This is just for immediate
  // feedback; the server check is the one that actually matters.
  function maxFlightDateIso(): string {
    const d = new Date(`${targetDate}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + rangeAfter);
    return d.toISOString().slice(0, 10);
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (isRoundTrip) {
      if (!returnDate) {
        setError("Vui lòng chọn ngày về.");
        return;
      }
      if (returnDate <= maxFlightDateIso()) {
        setError("Ngày về phải sau ngày bay muộn nhất trong khoảng theo dõi.");
        return;
      }
    }
    setSubmitting(true);
    try {
      const resp = await fetch("/api/routes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          origin,
          destination,
          targetDate,
          rangeBefore,
          rangeAfter,
          timeWindow: timeWindow || undefined,
          returnDate: isRoundTrip ? returnDate : undefined,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setError(data.error ?? "Có lỗi xảy ra.");
        return;
      }
      showToast("Đã thêm chặng bay");
      router.push("/");
      router.refresh();
    } catch {
      setError("Không kết nối được máy chủ, thử lại sau.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="form-page">
      <Link className="back-link" href="/">
        ← Danh sách
      </Link>
      <h1>Thêm chặng bay</h1>
      <p className="page-intro">
        Chọn ngày dự kiến bay. Hệ thống theo dõi giá cho từng ngày trong khoảng trước và sau ngày đó
        (mặc định 4 ngày mỗi bên).
      </p>

      <form className="stack" onSubmit={onSubmit}>
        <label>
          Điểm đi (tên thành phố hoặc mã sân bay)
          <input placeholder="Hà Nội hoặc HAN" value={origin} onChange={(e) => setOrigin(e.target.value)} required />
        </label>
        <label>
          Điểm đến (tên thành phố hoặc mã sân bay)
          <input placeholder="Cần Thơ hoặc VCA" value={destination} onChange={(e) => setDestination(e.target.value)} required />
        </label>
        <label>
          Ngày dự kiến bay
          <input type="date" value={targetDate} onChange={(e) => setTargetDate(e.target.value)} required />
        </label>
        <label>
          Loại vé
          <select
            value={isRoundTrip ? "round_trip" : "one_way"}
            onChange={(e) => setIsRoundTrip(e.target.value === "round_trip")}
          >
            <option value="one_way">Một chiều</option>
            <option value="round_trip">Khứ hồi</option>
          </select>
        </label>
        {isRoundTrip && (
          <label>
            Ngày về (áp dụng chung cho mọi ngày trong khoảng)
            <input type="date" value={returnDate} onChange={(e) => setReturnDate(e.target.value)} required />
          </label>
        )}
        <div className="field-row">
          <label>
            Theo dõi thêm trước (ngày)
            <input
              type="number"
              min={0}
              max={30}
              value={rangeBefore}
              onChange={(e) => setRangeBefore(Number(e.target.value))}
              required
            />
          </label>
          <label>
            Theo dõi thêm sau (ngày)
            <input
              type="number"
              min={0}
              max={30}
              value={rangeAfter}
              onChange={(e) => setRangeAfter(Number(e.target.value))}
              required
            />
          </label>
        </div>
        <label>
          Khung giờ mong muốn (tùy chọn)
          <TimeWindowPicker value={timeWindow} onChange={setTimeWindow} />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <button type="submit" disabled={submitting} aria-busy={submitting}>
          {submitting ? "Đang thêm..." : "Bắt đầu theo dõi"}
        </button>
      </form>
    </main>
  );
}
