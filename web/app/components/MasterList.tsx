import Link from "next/link";
import type { MasterListRow } from "@/lib/dashboardView";
import { BookOtherButton } from "./MarkBookedButton";
import MasterListItem from "./MasterListItem";

export interface MasterListSection {
  key: string;
  label: string;
  rows: MasterListRow[];
}

export default function MasterList({
  sections,
  selectedId,
}: {
  sections: MasterListSection[];
  selectedId: string | null;
}) {
  const hasAnyRows = sections.some((s) => s.rows.length > 0);
  if (!hasAnyRows) {
    return (
      <div className="empty">
        <p>Chưa theo dõi chặng bay nào.</p>
        <Link className="button" href="/add-route">
          + Thêm chặng đầu tiên
        </Link>
      </div>
    );
  }

  return (
    <div className="master-list">
      <div className="master-list-tools">
        <BookOtherButton />
      </div>
      {sections.map(
        (section) =>
          section.rows.length > 0 && (
            <section className="master-list-section" key={section.key} aria-label={section.label}>
              <h2 className="master-list-section-label">
                {section.label}
                <span className="section-count">{section.rows.length}</span>
              </h2>
              {section.rows.map((row) => (
                <MasterListItem key={row.id} row={row} isSelected={row.id === selectedId} />
              ))}
            </section>
          )
      )}
    </div>
  );
}
