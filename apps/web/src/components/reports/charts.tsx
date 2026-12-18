"use client";

import { useState, type ReactNode } from "react";
import type { ReportBucket, ReportSeriesPoint } from "@ovozai/contracts";
import { shortDate } from "@/lib/report-format";

/**
 * Lightweight, dependency-free SVG charts for the Reports page. Colours are the
 * dark-surface steps of a CVD-validated categorical palette; identity is never
 * colour-alone (legends + per-mark tooltips + a data-table fallback).
 */
export const VIZ = {
  calls: "#338ced", // blue (slot 1)
  bookings: "#00a888", // aqua (slot 3)
  quality: "#9887ef", // violet (slot 7)
  positive: "#00a888",
  neutral: "#7c8494",
  negative: "#eb6263",
  grid: "rgba(255,255,255,0.07)",
  axis: "rgba(255,255,255,0.4)",
} as const;

const W = 640;
const H = 200;
const PAD = { top: 12, right: 8, bottom: 22, left: 34 };
const PLOT_W = W - PAD.left - PAD.right;
const PLOT_H = H - PAD.top - PAD.bottom;

function niceMax(max: number): number {
  if (max <= 4) return Math.max(1, Math.ceil(max));
  const mag = 10 ** Math.floor(Math.log10(max));
  const step = [1, 2, 2.5, 5, 10].find((s) => s * mag * 4 >= max) ?? 10;
  return step * mag * 4;
}

function yTicks(max: number): number[] {
  return [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(max * f * 100) / 100);
}

/** Every ~n-th date label so the x-axis never collides. */
function labelEvery(count: number): number {
  return Math.max(1, Math.ceil(count / 8));
}

export function Legend({
  items,
}: {
  items: Array<{ label: string; color: string; shape?: "bar" | "line" }>;
}) {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-white/60">
      {items.map((item) => (
        <li key={item.label} className="flex items-center gap-1.5">
          <span
            aria-hidden
            className={
              item.shape === "line" ? "h-0.5 w-3.5 rounded-full" : "h-2.5 w-2.5 rounded-[3px]"
            }
            style={{ background: item.color }}
          />
          {item.label}
        </li>
      ))}
    </ul>
  );
}

function Tooltip({ x, children }: { x: number; children: ReactNode }) {
  // Keep the tooltip inside the plot: flip to the left in the right half.
  const left = x > W / 2;
  return (
    <div
      role="status"
      className="pointer-events-none absolute top-2 z-10 min-w-[8.5rem] rounded-lg border border-white/10 bg-[#11131c]/95 px-3 py-2 text-xs text-white/80 shadow-xl"
      style={left ? { right: `${((W - x) / W) * 100 + 2}%` } : { left: `${(x / W) * 100 + 2}%` }}
    >
      {children}
    </div>
  );
}

function Axes({
  max,
  keys,
  format,
}: {
  max: number;
  keys: string[];
  format?: (v: number) => string;
}) {
  const every = labelEvery(keys.length);
  const step = PLOT_W / Math.max(keys.length, 1);
  return (
    <>
      {yTicks(max).map((t) => {
        const y = PAD.top + PLOT_H - (t / max) * PLOT_H;
        return (
          <g key={t}>
            <line x1={PAD.left} x2={W - PAD.right} y1={y} y2={y} stroke={VIZ.grid} />
            <text x={PAD.left - 6} y={y + 3} textAnchor="end" fontSize={10} fill={VIZ.axis}>
              {format ? format(t) : t}
            </text>
          </g>
        );
      })}
      {keys.map((key, i) =>
        i % every === 0 ? (
          <text
            key={key}
            x={PAD.left + step * i + step / 2}
            y={H - 6}
            textAnchor="middle"
            fontSize={10}
            fill={VIZ.axis}
          >
            {shortDate(key)}
          </text>
        ) : null,
      )}
    </>
  );
}

/** Daily calls (bars) with the bookings made on those calls (inner bars). */
export function CallsBookingsChart({ series }: { series: ReportSeriesPoint[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = niceMax(Math.max(1, ...series.map((p) => p.calls)));
  const step = PLOT_W / Math.max(series.length, 1);
  const barW = Math.max(2, Math.min(22, step - 2));
  const hovered = hover !== null ? series[hover] : undefined;

  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full"
        role="img"
        aria-label="Calls and bookings per day"
      >
        <Axes max={max} keys={series.map((p) => p.date)} />
        {series.map((p, i) => {
          const x = PAD.left + step * i + (step - barW) / 2;
          const hCalls = (p.calls / max) * PLOT_H;
          const hBook = (Math.min(p.bookings, p.calls || p.bookings) / max) * PLOT_H;
          const base = PAD.top + PLOT_H;
          return (
            <g key={p.date} opacity={hover === null || hover === i ? 1 : 0.55}>
              {p.calls > 0 ? (
                <rect
                  x={x}
                  y={base - hCalls}
                  width={barW}
                  height={hCalls}
                  rx={Math.min(4, barW / 2)}
                  fill={VIZ.calls}
                />
              ) : null}
              {p.bookings > 0 ? (
                <rect
                  x={x + barW * 0.25}
                  y={base - hBook}
                  width={barW * 0.5}
                  height={hBook}
                  rx={Math.min(3, barW / 4)}
                  fill={VIZ.bookings}
                  stroke="#0b0d14"
                  strokeWidth={1}
                />
              ) : null}
              {/* Hit target larger than the mark. */}
              <rect
                x={PAD.left + step * i}
                y={PAD.top}
                width={step}
                height={PLOT_H}
                fill="transparent"
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
              />
            </g>
          );
        })}
      </svg>
      {hovered && hover !== null ? (
        <Tooltip x={PAD.left + step * hover + step / 2}>
          <p className="font-medium text-white">{shortDate(hovered.date)}</p>
          <p>Calls: {hovered.calls}</p>
          <p>Bookings: {hovered.bookings}</p>
        </Tooltip>
      ) : null}
    </div>
  );
}

/** Average AI quality score per day (line; gaps where nothing was analysed). */
export function QualityChart({ series }: { series: ReportSeriesPoint[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = 100;
  const step = PLOT_W / Math.max(series.length, 1);
  const xy = (i: number, v: number) =>
    [PAD.left + step * i + step / 2, PAD.top + PLOT_H - (v / max) * PLOT_H] as const;

  // Split into segments at nulls so gaps stay visible.
  const segments: string[] = [];
  let current = "";
  series.forEach((p, i) => {
    if (p.avgQuality === null) {
      if (current) segments.push(current);
      current = "";
      return;
    }
    const [x, y] = xy(i, p.avgQuality);
    current += `${current ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)} `;
  });
  if (current) segments.push(current);
  const hovered = hover !== null ? series[hover] : undefined;

  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full"
        role="img"
        aria-label="Average quality score per day"
      >
        <Axes max={max} keys={series.map((p) => p.date)} />
        {segments.map((d) => (
          <path
            key={d}
            d={d}
            fill="none"
            stroke={VIZ.quality}
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        ))}
        {series.map((p, i) => {
          if (p.avgQuality === null) return null;
          const [x, y] = xy(i, p.avgQuality);
          return (
            <circle
              key={p.date}
              cx={x}
              cy={y}
              r={hover === i ? 4.5 : 3}
              fill={VIZ.quality}
              stroke="#0b0d14"
              strokeWidth={2}
            />
          );
        })}
        {hover !== null ? (
          <line
            x1={xy(hover, 0)[0]}
            x2={xy(hover, 0)[0]}
            y1={PAD.top}
            y2={PAD.top + PLOT_H}
            stroke="rgba(255,255,255,0.25)"
            strokeDasharray="3 3"
          />
        ) : null}
        {series.map((p, i) => (
          <rect
            key={p.date}
            x={PAD.left + step * i}
            y={PAD.top}
            width={step}
            height={PLOT_H}
            fill="transparent"
            onMouseEnter={() => setHover(i)}
            onMouseLeave={() => setHover(null)}
          />
        ))}
      </svg>
      {hovered && hover !== null ? (
        <Tooltip x={xy(hover, 0)[0]}>
          <p className="font-medium text-white">{shortDate(hovered.date)}</p>
          <p>Avg quality: {hovered.avgQuality === null ? "—" : hovered.avgQuality}</p>
        </Tooltip>
      ) : null}
    </div>
  );
}

/** Caller sentiment per day as stacked bars (positive / neutral / negative). */
export function SentimentChart({ series }: { series: ReportSeriesPoint[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const totals = series.map((p) => p.positive + p.neutral + p.negative);
  const max = niceMax(Math.max(1, ...totals));
  const step = PLOT_W / Math.max(series.length, 1);
  const barW = Math.max(2, Math.min(22, step - 2));
  const hovered = hover !== null ? series[hover] : undefined;
  const base = PAD.top + PLOT_H;

  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full"
        role="img"
        aria-label="Caller sentiment per day"
      >
        <Axes max={max} keys={series.map((p) => p.date)} />
        {series.map((p, i) => {
          const x = PAD.left + step * i + (step - barW) / 2;
          let y = base;
          const parts = [
            { v: p.positive, c: VIZ.positive },
            { v: p.neutral, c: VIZ.neutral },
            { v: p.negative, c: VIZ.negative },
          ];
          return (
            <g key={p.date} opacity={hover === null || hover === i ? 1 : 0.55}>
              {parts.map((part, j) => {
                if (part.v === 0) return null;
                const h = (part.v / max) * PLOT_H;
                y -= h;
                return (
                  <rect
                    key={j}
                    x={x}
                    y={y}
                    width={barW}
                    height={Math.max(1, h - 1)}
                    rx={Math.min(3, barW / 3)}
                    fill={part.c}
                  />
                );
              })}
              <rect
                x={PAD.left + step * i}
                y={PAD.top}
                width={step}
                height={PLOT_H}
                fill="transparent"
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
              />
            </g>
          );
        })}
      </svg>
      {hovered && hover !== null ? (
        <Tooltip x={PAD.left + step * hover + step / 2}>
          <p className="font-medium text-white">{shortDate(hovered.date)}</p>
          <p>Positive: {hovered.positive}</p>
          <p>Neutral: {hovered.neutral}</p>
          <p>Negative: {hovered.negative}</p>
        </Tooltip>
      ) : null}
    </div>
  );
}

/** Horizontal bars for a categorical distribution (single hue: magnitude). */
export function DistributionBars({
  buckets,
  labels,
  emptyText = "No data in this period.",
}: {
  buckets: ReportBucket[];
  labels?: Record<string, string>;
  emptyText?: string;
}) {
  const total = buckets.reduce((sum, b) => sum + b.count, 0);
  if (total === 0)
    return <p className="px-3 py-6 text-center text-xs text-white/45">{emptyText}</p>;
  const max = Math.max(...buckets.map((b) => b.count));
  return (
    <ul className="flex flex-col gap-2.5 px-3 py-2">
      {buckets.map((b) => {
        const share = b.count / total;
        return (
          <li
            key={b.key}
            title={`${labels?.[b.key] ?? b.key}: ${b.count} (${Math.round(share * 100)}%)`}
          >
            <div className="mb-1 flex items-baseline justify-between gap-2 text-xs">
              <span className="truncate text-white/75">{labels?.[b.key] ?? b.key}</span>
              <span className="shrink-0 tabular-nums text-white/50">
                {b.count} · {Math.round(share * 100)}%
              </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-white/[0.05]">
              <div
                className="h-full rounded-full"
                style={{ width: `${Math.max(2, (b.count / max) * 100)}%`, background: VIZ.calls }}
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** 7×24 weekday×hour call-volume heatmap (sequential single hue). */
export function Heatmap({ grid, timezone }: { grid: number[][]; timezone: string }) {
  const max = Math.max(0, ...grid.flat());
  return (
    <div className="overflow-x-auto px-3 pb-2">
      <table className="w-full min-w-[560px] border-separate border-spacing-[2px] text-[10px] text-white/45">
        <caption className="sr-only">Calls by weekday and hour ({timezone})</caption>
        <thead>
          <tr>
            <th scope="col" className="w-9" />
            {Array.from({ length: 24 }, (_, h) => (
              <th key={h} scope="col" className="font-normal">
                {h % 3 === 0 ? String(h).padStart(2, "0") : <span className="sr-only">{h}</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {grid.map((row, d) => (
            <tr key={WEEKDAYS[d]}>
              <th scope="row" className="pr-1 text-left font-normal">
                {WEEKDAYS[d]}
              </th>
              {row.map((n, h) => {
                const intensity = max > 0 ? n / max : 0;
                return (
                  <td
                    key={h}
                    title={`${WEEKDAYS[d]} ${String(h).padStart(2, "0")}:00 — ${n} call${n === 1 ? "" : "s"}`}
                    className="h-5 rounded-[3px]"
                    style={{
                      background:
                        n === 0
                          ? "rgba(255,255,255,0.035)"
                          : `rgba(51,140,237,${(0.22 + intensity * 0.78).toFixed(2)})`,
                    }}
                  >
                    <span className="sr-only">{n}</span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-2 flex items-center justify-end gap-2 text-[10px] text-white/45">
        <span>Fewer</span>
        {[0.22, 0.48, 0.74, 1].map((a) => (
          <span
            key={a}
            aria-hidden
            className="h-2.5 w-4 rounded-[3px]"
            style={{ background: `rgba(51,140,237,${a})` }}
          />
        ))}
        <span>More{max > 0 ? ` (max ${max})` : ""}</span>
      </div>
    </div>
  );
}
