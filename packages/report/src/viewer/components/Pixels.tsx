import type { PixelMetrics, PixelMotionRecord } from "@motionpr/core";
import { ms, num } from "../format.ts";
import {
  ENGINE_LABEL,
  pixelAt,
  pixelMeasure,
  pixelPath,
  type CheckpointView,
  type PixelMeasure,
  type PixelTrackView,
} from "../model.ts";
import { useSeek, useTime } from "../state.tsx";
import { LineChart, type Series } from "./Scroll.tsx";
import { SectionTitle, SeverityMark, Tag, cx } from "./ui.tsx";

const BASE = "#839CF6";
const CAND = "#ECA67A";

/** Both sides of a view with their colors; a side that has no record is left out. */
function sidesOf(view: PixelTrackView): [PixelMotionRecord, string, "baseline" | "candidate"][] {
  return (
    [
      [view.baseline, BASE, "baseline"],
      [view.candidate, CAND, "candidate"],
    ] as const
  ).filter(([r]) => r) as [PixelMotionRecord, string, "baseline" | "candidate"][];
}

/** What to plot for a pair: distance, unless neither side moved and only colours changed. */
function measureOf(view: PixelTrackView): PixelMeasure {
  return sidesOf(view).some(([r]) => pixelMeasure(r) === "travel") ? "travel" : "change";
}

// ---------------------------------------------------------------------------------------------
// Timeline lane
// ---------------------------------------------------------------------------------------------

/** Timeline row of a canvas or video: how far its picture has moved, for both sides. */
export function PixelLaneRow({
  view,
  selected,
  x,
  width,
  height,
  labelWidth,
  onSelect,
}: {
  view: PixelTrackView;
  selected: boolean;
  x: (t: number) => number;
  width: number;
  height: number;
  labelWidth: number;
  onSelect: () => void;
}) {
  const measure = measureOf(view);
  const lanes = sidesOf(view).map(([r, color, side]) => ({
    color,
    side,
    path: pixelPath(r, measure),
  }));
  const top = Math.max(...lanes.flatMap((l) => l.path.map((p) => p.y)), 1e-6);
  const d = (path: { t: number; y: number }[]) =>
    path
      .map((p, i) => {
        const y = height - 3 - (p.y / top) * (height - 6);
        return `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y.toFixed(1)}`;
      })
      .join("");
  return (
    <div
      role="row"
      aria-selected={selected}
      className={cx(
        "relative flex border-b border-white/[0.04]",
        selected ? "bg-violet/[0.09]" : "hover:bg-white/[0.02]",
      )}
      style={{ height }}
    >
      <button
        type="button"
        role="gridcell"
        onClick={onSelect}
        aria-pressed={selected}
        aria-label={`${view.label}, motion in a ${view.engine}, ${view.status}${view.severity ? `, ${view.severity}` : ""}`}
        className="sticky left-0 z-10 flex shrink-0 items-center gap-2 border-r bg-g-900 px-3 text-left"
        style={{ width: labelWidth }}
        data-track={view.key}
      >
        {selected && <span className="absolute top-0 left-0 h-full w-[2px] bg-violet-hi" />}
        <SeverityMark severity={view.severity} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs text-paper">{view.label}</span>
          <span className="block truncate font-mono text-2xs text-g-400">
            {view.detail} · pixels
          </span>
        </span>
        {view.status === "added" && <Tag tone="cand">new</Tag>}
        {view.status === "removed" && <Tag>gone</Tag>}
      </button>
      <div role="gridcell" className="relative flex-1" onClick={onSelect}>
        <svg width={width} height={height} className="absolute inset-0" aria-hidden="true">
          {lanes.map((l) => (
            <path
              key={l.side}
              d={d(l.path)}
              fill="none"
              stroke={l.color}
              strokeWidth={1.5}
              strokeDasharray={l.side === "baseline" && lanes.length > 1 ? "3 2" : undefined}
            />
          ))}
        </svg>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Inspector
// ---------------------------------------------------------------------------------------------

function MetricsTable({ b, c }: { b: PixelMetrics | null; c: PixelMetrics | null }) {
  const speed = (m: PixelMetrics, v: number) =>
    m.measure === "travel" ? `${num(v, 2)} px/ms` : `${num(v * 100, 0)}% brightness/s`;
  const rows: [string, (m: PixelMetrics) => string][] = [
    [
      "moved",
      (m) =>
        m.measure === "change"
          ? "in place"
          : m.angle === null
            ? "no one way"
            : `${num(m.distance, 0)} px at ${num(m.angle, 0)}°`,
    ],
    ["path length", (m) => (m.measure === "travel" ? `${num(m.travel, 0)} px` : "—")],
    [
      "duration",
      (m) =>
        m.endless ? "never rests" : m.duration === null ? "no movement" : `${ms(m.duration)}`,
    ],
    ["peak speed", (m) => speed(m, m.peakSpeed)],
    ["mean speed", (m) => speed(m, m.meanSpeed)],
    ["moving at once", (m) => `${num(m.coverage * 100, 0)}% of the picture`],
    ["pictures", (m) => String(m.samples)],
  ];
  return (
    <table className="w-full text-xs tabular">
      <thead>
        <tr className="text-left font-mono text-2xs text-g-400">
          <th className="py-1 font-normal">metric</th>
          {b && <th className="py-1 font-normal text-base">baseline</th>}
          {c && <th className="py-1 font-normal text-cand">candidate</th>}
        </tr>
      </thead>
      <tbody>
        {rows.map(([label, format]) => {
          const vb = b ? format(b) : null;
          const vc = c ? format(c) : null;
          return (
            <tr key={label} className="border-t border-white/[0.05]">
              <td className="py-1 text-g-300">{label}</td>
              {b && <td className="py-1 text-g-200">{vb}</td>}
              {c && (
                <td className={cx("py-1", vb !== null && vb !== vc ? "text-paper" : "text-g-200")}>
                  {vc}
                </td>
              )}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

const MAP_W = 300;
const MAP_H = 168;

/** The element's picture, drawn to scale, with the way its moving region went on both sides. */
function PathMap({ view }: { view: PixelTrackView }) {
  const sides = sidesOf(view);
  const width = Math.max(...sides.map(([r]) => r.size.width), 1);
  const height = Math.max(...sides.map(([r]) => r.size.height), 1);
  const k = Math.min((MAP_W - 2) / width, (MAP_H - 2) / height);
  const left = (MAP_W - width * k) / 2;
  const top = (MAP_H - height * k) / 2;
  const routes = sides.map(([r, color, side]) => {
    const end = r.samples.at(-1) ?? { x: 0, y: 0 };
    // The region covers the whole way: its first position is the middle, less half of that way.
    const cx = r.region ? r.region.x + r.region.width / 2 : r.size.width / 2;
    const cy = r.region ? r.region.y + r.region.height / 2 : r.size.height / 2;
    const points = r.samples.map((s) => ({
      x: left + (cx - end.x / 2 + s.x) * k,
      y: top + (cy - end.y / 2 + s.y) * k,
    }));
    return { region: r.region, color, side, points };
  });
  return (
    <figure className="m-0">
      <figcaption className="mb-1 font-mono text-2xs text-g-400">
        Where it moved, in the picture ({num(width, 0)} × {num(height, 0)} px)
      </figcaption>
      <svg
        viewBox={`0 0 ${MAP_W} ${MAP_H}`}
        className="w-full"
        role="img"
        aria-label={`Path of the moving region: ${routes.map((r) => r.side).join(", ")}`}
      >
        <rect
          x={left}
          y={top}
          width={width * k}
          height={height * k}
          fill="rgb(255 255 255 / 0.02)"
          stroke="rgb(255 255 255 / 0.14)"
        />
        {routes.map(({ region, color, side, points }) => (
          <g key={side}>
            {region && (
              <rect
                x={left + region.x * k}
                y={top + region.y * k}
                width={region.width * k}
                height={region.height * k}
                fill={`${color}14`}
                stroke={`${color}66`}
                strokeDasharray="3 2"
              />
            )}
            <path
              d={points
                .map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
                .join("")}
              fill="none"
              stroke={color}
              strokeWidth={1.6}
              strokeDasharray={side === "baseline" && routes.length > 1 ? "3 2" : undefined}
            />
            {points.length > 0 && (
              <circle cx={points.at(-1)!.x} cy={points.at(-1)!.y} r={2.6} fill={color} />
            )}
          </g>
        ))}
      </svg>
    </figure>
  );
}

export function PixelInspector({
  view,
  checkpoint,
}: {
  view: PixelTrackView;
  checkpoint: CheckpointView;
}) {
  const t = useTime();
  const seek = useSeek();
  const cmp = view.comparison;
  const sides = sidesOf(view);
  const measure = measureOf(view);
  const readable = sides.some(([r]) => r.samples.length > 0);
  const domain: [number, number] = [
    0,
    Math.max(checkpoint.duration, ...sides.map(([r]) => r.samples.at(-1)?.time ?? 0), 1),
  ];
  const path: Series[] = sides.map(([r, color, side]) => ({
    name: side,
    color,
    // Brightness in percent, which is how the rest of this panel speaks of it.
    points: pixelPath(r, measure).map((p) => (measure === "travel" ? p : { t: p.t, y: p.y * 100 })),
  }));
  const curves = (pick: "curve" | "velocityCurve"): Series[] =>
    sides.flatMap(([, color, side]) => {
      const values = cmp?.[side]?.[pick];
      return values
        ? [{ name: side, color, points: values.map((y, i) => ({ t: i / (values.length - 1), y })) }]
        : [];
    });
  const progress = curves("curve");
  const speed = curves("velocityCurve");
  const ref = view.candidate ?? view.baseline!;
  const now = (r: PixelMotionRecord) => {
    const v = pixelAt(r, measure, t);
    return v === undefined
      ? "—"
      : measure === "travel"
        ? `${num(v, 0)} px`
        : `${num(v * 100, 0)}% brighter or darker`;
  };
  return (
    <div className="flex flex-col gap-4 p-3">
      <header>
        <div className="flex items-center gap-2">
          <SeverityMark severity={view.severity} />
          <h3 className="text-sm text-paper">{view.label}</h3>
          <Tag>{ENGINE_LABEL[view.engine]}</Tag>
        </div>
        <p className="mt-1 text-xs text-g-400">
          Motion estimated from the pixels of this {view.detail} while it played. It is never
          replayed; filmstrip frames show its last picture.
        </p>
        {readable && (
          <p className="mt-1 font-mono text-2xs text-g-300 tabular">
            at {ms(t)}:{" "}
            {view.baseline ? <span className="text-base">{now(view.baseline)}</span> : null}
            {view.baseline && view.candidate ? " · " : null}
            {view.candidate ? <span className="text-cand">{now(view.candidate)}</span> : null}
          </p>
        )}
      </header>
      {cmp && cmp.changes.length > 0 && (
        <section>
          <SectionTitle>Changes</SectionTitle>
          <ul className="flex flex-col gap-1">
            {cmp.changes.map((change, i) => (
              <li key={i} className="flex gap-2 text-xs">
                <SeverityMark severity={change.severity} />
                <span className="text-g-200">{change.message}</span>
                {change.measurement !== "measured" && <Tag>{change.measurement}</Tag>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {readable && (
        <>
          <section>
            <SectionTitle>Metrics</SectionTitle>
            {cmp ? (
              <MetricsTable b={cmp.baseline} c={cmp.candidate} />
            ) : (
              <p className="text-xs text-g-400">Accept a baseline to compare this motion.</p>
            )}
          </section>
          <PathMap view={view} />
          <LineChart
            series={path}
            domain={domain}
            t={t}
            unit={measure === "travel" ? "px" : "% brightness"}
            title={measure === "travel" ? "Distance moved over time" : "Change over time"}
            onSeek={seek}
          />
          {progress.length > 0 && (
            <LineChart
              series={progress}
              domain={[0, 1]}
              t={-1}
              unit="normalized"
              title="Normalized progress over the movement (easing)"
              onSeek={() => undefined}
            />
          )}
          {speed.length > 0 && (
            <LineChart
              series={speed}
              domain={[0, 1]}
              t={-1}
              unit="normalized"
              title="Speed over the movement, relative to its peak"
              onSeek={() => undefined}
            />
          )}
        </>
      )}
      <section>
        <SectionTitle>Measurement</SectionTitle>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 font-mono text-2xs">
          <dt className="text-g-400">element</dt>
          <dd className="break-all text-g-200">{ref.element.selector}</dd>
          <dt className="text-g-400">read at</dt>
          <dd className="text-g-200">
            {ref.grid.width} × {ref.grid.height} ({num(ref.grid.scale, 1)} px per pixel)
          </dd>
          <dt className="text-g-400">clock</dt>
          <dd className="text-g-200">{ref.clock === "media" ? "the video's own" : "window"}</dd>
          {Object.entries(ref.meta).map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-g-400">{k}</dt>
              <dd className="text-g-200">{String(v)}</dd>
            </div>
          ))}
        </dl>
        {ref.completeness.status !== "complete" && (
          <p className="mt-1 text-2xs text-sev-uncertain">
            {ref.completeness.status}: {ref.completeness.reasons.join(" ")}
          </p>
        )}
      </section>
    </div>
  );
}
