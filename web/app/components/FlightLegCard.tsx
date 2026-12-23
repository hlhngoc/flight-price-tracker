import { cityNameForCode } from "@/lib/airports";
import { formatTime } from "@/lib/dateFormat";

export default function FlightLegCard({
  tag,
  originCode,
  destinationCode,
  departureTime,
}: {
  tag: "OUTBOUND" | "RETURN";
  originCode: string;
  destinationCode: string;
  departureTime: string | null;
}) {
  const originCity = cityNameForCode(originCode);
  const destCity = cityNameForCode(destinationCode);
  return (
    <div className="leg-card">
      <span className="leg-tag">{tag === "OUTBOUND" ? "Chiều đi" : "Chiều về"}</span>
      <div className="leg-route">
        <div className="leg-end">
          <span className="leg-code">{originCode}</span>
          {originCity && <span className="leg-city">{originCity}</span>}
        </div>
        <div className="leg-path" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
            <path d="M16 21h-2l-5-8H3.5a1.5 1.5 0 0 1 0-3H9l5-8h2l-2.5 8H19l1.5-2H22l-1 3.5 1 3.5h-1.5L19 13h-5.5z" />
          </svg>
        </div>
        <div className="leg-end leg-end-right">
          <span className="leg-code">{destinationCode}</span>
          {destCity && <span className="leg-city">{destCity}</span>}
        </div>
      </div>
      {departureTime && (
        <div className="leg-time">
          Khởi hành <strong>{formatTime(departureTime)}</strong>
        </div>
      )}
    </div>
  );
}
