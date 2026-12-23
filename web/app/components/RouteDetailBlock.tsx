import { formatDmy } from "@/lib/dateFormat";
import { formatPrice, type RouteInfo } from "@/lib/dashboardView";
import FlightLegCard from "./FlightLegCard";
import MarkBookedButton from "./MarkBookedButton";
import PriceComparisonBlock from "./PriceComparisonBlock";
import PriceHistoryChart from "./PriceHistoryChart";

const STATUS_LABEL_VI: Record<string, string> = {
  tracking: "Đang theo dõi",
  booked: "Đã đặt",
  expired: "Hết hạn",
};

// One route's full stepper: leg card(s) + one combined price comparison
// block. showDateHeader is on for event groups with multiple candidate
// routes, so the user can tell which candidate each block belongs to.
export default function RouteDetailBlock({ routeInfo, showDateHeader }: { routeInfo: RouteInfo; showDateHeader: boolean }) {
  const { route, prices, trend } = routeInfo;
  const isRoundTrip = !!route.return_date;
  const outboundPrice = prices[0];

  return (
    <div className="route-detail-block">
      {showDateHeader && (
        <div className="route-detail-header">
          <span className="route-detail-date">
            Bay {formatDmy(route.flight_date)}
            {isRoundTrip && ` — về ${formatDmy(route.return_date)}`}
          </span>
          <span className={`status status-${route.status}`}>{STATUS_LABEL_VI[route.status] ?? route.status}</span>
        </div>
      )}
      {route.ai_reasoning && <p className="subtext route-detail-reasoning">{route.ai_reasoning}</p>}

      <FlightLegCard
        tag="OUTBOUND"
        originCode={route.origin}
        destinationCode={route.destination}
        departureTime={outboundPrice?.departure_time ?? null}
      />
      {isRoundTrip && (
        <>
          <div className="stepper-connector" />
          <FlightLegCard
            tag="RETURN"
            originCode={route.destination}
            destinationCode={route.origin}
            departureTime={outboundPrice?.return_departure_time ?? null}
          />
        </>
      )}

      <div className="price-comparison-spacer" />
      {/* No price block for a ticket bought outside the tracker: nothing is pending */}
      {(prices.length > 0 || route.status !== "booked") && (
        <PriceComparisonBlock prices={prices} trend={trend.trend} isRoundTrip={isRoundTrip} />
      )}
      {prices.length > 0 && <PriceHistoryChart routeId={route.id} />}

      {/* On phones this sticks to the bottom, so price + action stay in reach */}
      <div className="booking-bar">
        <span className="booking-bar-summary">
          <span className="booking-bar-date">
            {route.origin} → {route.destination}
            {route.flight_date && `, ${formatDmy(route.flight_date).slice(0, 5)}`}
          </span>
          <strong>{outboundPrice ? formatPrice(outboundPrice.price) : route.status === "booked" ? "Đã đặt vé" : "Chưa có giá"}</strong>
        </span>
        <MarkBookedButton route={route} />
      </div>
    </div>
  );
}
