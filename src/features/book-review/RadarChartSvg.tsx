import { computeRadarGeometry, MAX_REVIEW_RATING, MIN_REVIEW_DIMENSIONS } from "../../core/bookReview/presets";
import type { BookReviewDimension } from "../../core/bookReview/types";

export interface RadarChartSvgProps {
  dimensions: readonly BookReviewDimension[];
  size?: number;
  compact?: boolean;
  onChangeScore?: (id: string, score: number) => void;
}

const RINGS = [0.25, 0.5, 0.75, 1];

export function RadarChartSvg({
  dimensions,
  size = 228,
  compact = false,
  onChangeScore,
}: RadarChartSvgProps) {
  const count = dimensions.length;
  if (count < MIN_REVIEW_DIMENSIONS) return null;

  const viewBoxW = 360;
  const viewBoxH = 236;
  const cx = viewBoxW / 2;
  const cy = viewBoxH / 2;
  const radius = compact ? 60 : 66;
  const labelOffset = compact ? 15 : 18;
  const renderHeight = size;
  const renderWidth = Math.round(renderHeight * (viewBoxW / viewBoxH));

  const outerPoints = computeRadarGeometry(count, cx, cy, radius, labelOffset);
  const dataPoints = computeRadarGeometry(
    count,
    cx,
    cy,
    radius,
    labelOffset,
    dimensions.map((d) => d.score),
  );

  const polygonStr = (pts: ReadonlyArray<{ x: number; y: number }>) =>
    pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");

  return (
    <svg
      className={`book-review-radar-svg${compact ? " is-compact" : ""}`}
      width={renderWidth}
      height={renderHeight}
      viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
      role="img"
      aria-label={dimensions.map((d) => `${d.label} ${d.score}/${MAX_REVIEW_RATING}`).join(", ")}
    >
      {RINGS.map((level) => {
        const ringPts = computeRadarGeometry(count, cx, cy, radius * level, 0);
        return (
          <polygon
            key={level}
            className={`book-review-radar-ring${level === 1 ? " is-outer" : ""}`}
            points={polygonStr(ringPts)}
          />
        );
      })}

      {outerPoints.map((pt, index) => (
        <line
          key={dimensions[index].id}
          className="book-review-radar-spoke"
          x1={cx}
          y1={cy}
          x2={pt.x}
          y2={pt.y}
        />
      ))}

      <polygon className="book-review-radar-area" points={polygonStr(dataPoints)} />

      {dataPoints.map((pt, index) => {
        const dim = dimensions[index];
        return (
          <circle
            key={dim.id}
            className={`book-review-radar-dot${onChangeScore ? " is-interactive" : ""}`}
            cx={pt.x}
            cy={pt.y}
            r={compact ? 3.5 : 4.2}
            onClick={
              onChangeScore
                ? () => onChangeScore(dim.id, dim.score >= MAX_REVIEW_RATING ? 1 : dim.score + 1)
                : undefined
            }
          >
            <title>{`${dim.label}: ${dim.score}/${MAX_REVIEW_RATING}`}</title>
          </circle>
        );
      })}

      {outerPoints.map((pt, index) => {
        const dim = dimensions[index];
        const cos = Math.cos(pt.angle);
        const anchor = Math.abs(cos) < 0.2 ? "middle" : cos > 0 ? "start" : "end";
        return (
          <text
            key={dim.id}
            className="book-review-radar-label"
            x={pt.labelX}
            y={pt.labelY}
            textAnchor={anchor}
            dominantBaseline="central"
          >
            {`${dim.label} · ${dim.score}`}
          </text>
        );
      })}
    </svg>
  );
}
