"use client";

// Shown when the dashboard's server render fails (e.g. Firestore is down).
export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="form-page">
      <div className="empty" role="alert">
        <p>Không tải được dữ liệu. Có thể do mạng hoặc database đang gián đoạn.</p>
        <button type="button" onClick={reset}>
          Thử lại
        </button>
      </div>
    </main>
  );
}
