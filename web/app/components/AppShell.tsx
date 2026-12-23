import type { ReactNode } from "react";

// Two-column split on desktop; on mobile (<768px, see globals.css) CSS
// toggles which panel is visible based on data-has-selection — both panels
// stay in the DOM either way, no separate mobile route needed.
export default function AppShell({
  masterPanel,
  detailPanel,
  hasSelection,
}: {
  masterPanel: ReactNode;
  detailPanel: ReactNode;
  hasSelection: boolean;
}) {
  return (
    <div className="app-shell" data-has-selection={hasSelection}>
      <div className="master-panel">{masterPanel}</div>
      <div className="detail-panel-wrap">{detailPanel}</div>
    </div>
  );
}

// Same two-column frame with placeholder rows, shown while data loads.
export function DashboardSkeleton() {
  return (
    <div className="app-shell" data-has-selection={false} role="status" aria-label="Đang tải danh sách chặng bay">
      <div className="master-panel">
        {Array.from({ length: 7 }, (_, i) => (
          <div className="skeleton-row" key={i}>
            <span className="skeleton skeleton-date" />
            <span className="skeleton skeleton-line" />
            <span className="skeleton skeleton-price" />
          </div>
        ))}
      </div>
      <div className="detail-panel-wrap">
        <div className="skeleton skeleton-title" />
        <div className="skeleton skeleton-card" />
        <div className="skeleton skeleton-card" />
      </div>
    </div>
  );
}
