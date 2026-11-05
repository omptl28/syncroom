/**
 * Hand-rolled SVG charts for the generated reports.
 *
 * Why not a charting library? The reports are static files (viewable on GitHub, in an IDE,
 * or a browser) produced by a Node script, and two chart shapes cover everything we need:
 *   - lineChart: latency CDFs ("what fraction of edits arrived within x ms?")
 *   - dotWhiskerChart: a point estimate with its 95% CI per category, per series
 *
 * Styling follows a validated colorblind-safe categorical palette (slot 1 = blue,
 * slot 2 = orange), a light and a dark variant chosen via prefers-color-scheme, thin marks,
 * a recessive grid, a legend, and native <title> tooltips on every data mark.
 * The same numbers are always also written as a Markdown/CSV table (the table view).
 */

export interface Series {
  name: string;
  /** Palette slot (1-based), fixed per entity so "Yjs" is always slot 1 across charts. */
  slot: number;
}

const PALETTE_LIGHT = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100'];
const PALETTE_DARK = ['#3987e5', '#d95926', '#199e70', '#c98500'];

function styleBlock(): string {
  const light = PALETTE_LIGHT.map((c, i) => `--s${i + 1}:${c};`).join('');
  const dark = PALETTE_DARK.map((c, i) => `--s${i + 1}:${c};`).join('');
  return `<style>
  svg{--surface:#fcfcfb;--ink:#0b0b0b;--ink2:#52514e;--grid:#e4e3df;--axis:#a6a49c;${light}
      font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}
  @media (prefers-color-scheme: dark){svg{--surface:#1a1a19;--ink:#f0efec;--ink2:#c3c2b7;--grid:#33332f;--axis:#6b6a63;${dark}}}
  .bg{fill:var(--surface)} .title{fill:var(--ink);font-size:15px;font-weight:600}
  .sub{fill:var(--ink2);font-size:12px} .tick{fill:var(--ink2);font-size:11px}
  .axlabel{fill:var(--ink2);font-size:12px} .grid{stroke:var(--grid);stroke-width:1}
  .axis{stroke:var(--axis);stroke-width:1} .legend{fill:var(--ink);font-size:12px}
  .hit{fill:transparent} .hit:hover + .dot, .dot:hover{stroke-width:3}
</style>`;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** "Nice" axis ticks (1, 2, 2.5, 5 × 10^k steps). */
export function niceTicks(min: number, max: number, count = 5): number[] {
  if (!(max > min)) return [min];
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const start = Math.floor(min / step) * step;
  const end = Math.ceil(max / step - 1e-9) * step; // last tick must reach (not stop short of) max
  const ticks: number[] = [];
  for (let i = 0; start + i * step <= end + step * 1e-9; i++) ticks.push(Number((start + i * step).toPrecision(12)));
  return ticks;
}

/** Formatter that gives every tick on one axis the same number of decimals (0, 0.5, 1.0 -> 0.0, 0.5, 1.0). */
function tickFormatter(ticks: number[]): (v: number) => string {
  const step = ticks.length > 1 ? Math.abs(ticks[1]! - ticks[0]!) : 1;
  // Fewest decimals that write the step exactly: 1 -> 0, 0.5 -> 1, 0.25 -> 2, 0.005 -> 3.
  let decimals = 0;
  while (decimals < 4 && Math.abs(step * 10 ** decimals - Math.round(step * 10 ** decimals)) > 1e-9) decimals++;
  return (v) => (Math.abs(v) >= 10000 ? `${(v / 1000).toFixed(0)}k` : v.toFixed(decimals));
}

interface Frame {
  width: number;
  height: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

function header(f: Frame, title: string, subtitle: string | undefined, legend: Series[]): string {
  let out = `<rect class="bg" width="${f.width}" height="${f.height}" rx="6"/>`;
  out += `<text class="title" x="${f.left}" y="24">${esc(title)}</text>`;
  if (subtitle) out += `<text class="sub" x="${f.left}" y="42">${esc(subtitle)}</text>`;
  // Legend: always present for >= 2 series, color swatch + name in ink color (never colored text).
  if (legend.length >= 2) {
    let x = f.left;
    const y = subtitle ? 62 : 46;
    for (const s of legend) {
      out += `<rect x="${x}" y="${y - 9}" width="12" height="12" rx="3" fill="var(--s${s.slot})"/>`;
      out += `<text class="legend" x="${x + 17}" y="${y + 1}">${esc(s.name)}</text>`;
      x += 17 + s.name.length * 7 + 22;
    }
  }
  return out;
}

export interface LineChartInput {
  title: string;
  subtitle?: string;
  xLabel: string;
  yLabel: string;
  series: (Series & { points: { x: number; y: number }[] })[];
  /** Clip the x axis (e.g. at the p99 of the slowest series) so a single outlier doesn't squash the plot. */
  xMax?: number;
  yIsFraction?: boolean;
}

export function lineChart(input: LineChartInput): string {
  const f: Frame = { width: 720, height: 420, left: 64, right: 24, top: 84, bottom: 56 };
  const pw = f.width - f.left - f.right;
  const ph = f.height - f.top - f.bottom;
  const allX = input.series.flatMap((s) => s.points.map((p) => p.x));
  const xMaxData = input.xMax ?? Math.max(...allX);
  const xTicks = niceTicks(0, xMaxData);
  const xMax = xTicks[xTicks.length - 1]!;
  const yTicks = input.yIsFraction ? [0, 0.25, 0.5, 0.75, 1] : niceTicks(0, Math.max(...input.series.flatMap((s) => s.points.map((p) => p.y))));
  const yMax = yTicks[yTicks.length - 1]!;
  const fmtX = tickFormatter(xTicks);
  const fmtY = tickFormatter(yTicks);
  const sx = (x: number) => f.left + (Math.min(x, xMax) / xMax) * pw;
  const sy = (y: number) => f.top + ph - (y / yMax) * ph;

  let body = '';
  for (const t of yTicks) {
    body += `<line class="grid" x1="${f.left}" x2="${f.left + pw}" y1="${sy(t)}" y2="${sy(t)}"/>`;
    body += `<text class="tick" x="${f.left - 8}" y="${sy(t) + 4}" text-anchor="end">${input.yIsFraction ? `${t * 100}%` : fmtY(t)}</text>`;
  }
  for (const t of xTicks) {
    body += `<text class="tick" x="${sx(t)}" y="${f.top + ph + 18}" text-anchor="middle">${fmtX(t)}</text>`;
  }
  body += `<line class="axis" x1="${f.left}" x2="${f.left + pw}" y1="${f.top + ph}" y2="${f.top + ph}"/>`;
  body += `<text class="axlabel" x="${f.left + pw / 2}" y="${f.height - 14}" text-anchor="middle">${esc(input.xLabel)}</text>`;
  body += `<text class="axlabel" transform="translate(16 ${f.top + ph / 2}) rotate(-90)" text-anchor="middle">${esc(input.yLabel)}</text>`;

  for (const s of input.series) {
    // Step-shaped path: an empirical CDF is a staircase, not a smooth curve.
    let d = '';
    let prevY = 0;
    s.points.forEach((p, i) => {
      d += i === 0 ? `M${sx(p.x)},${sy(0)} V${sy(p.y)}` : ` H${sx(p.x)} V${sy(p.y)}`;
      prevY = p.y;
    });
    void prevY;
    body += `<path d="${d}" fill="none" stroke="var(--s${s.slot})" stroke-width="2" stroke-linejoin="round"/>`;
    // Hover targets at a few quantiles, bigger than the line itself.
    for (const q of [0.5, 0.95, 0.99]) {
      const p = s.points.find((pt) => pt.y >= q);
      if (!p || p.x > xMax) continue;
      body += `<circle class="hit" cx="${sx(p.x)}" cy="${sy(p.y)}" r="9"><title>${esc(s.name)}: p${Math.round(q * 100)} ≈ ${p.x.toFixed(2)}</title></circle>`;
      body += `<circle class="dot" cx="${sx(p.x)}" cy="${sy(p.y)}" r="4" fill="var(--s${s.slot})" stroke="var(--surface)" stroke-width="2"><title>${esc(s.name)}: p${Math.round(q * 100)} ≈ ${p.x.toFixed(2)}</title></circle>`;
    }
  }
  return wrap(f, header(f, input.title, input.subtitle, input.series) + body, input.title);
}

export interface DotWhiskerInput {
  title: string;
  subtitle?: string;
  xLabel: string;
  yLabel: string;
  categories: string[];
  series: (Series & { values: ({ v: number; lo: number; hi: number } | null)[] })[];
  yMin?: number;
  yMax?: number;
  yIsFraction?: boolean;
  unit?: string;
}

/** Point estimate + 95% CI whisker, one column per category, series side by side. */
export function dotWhiskerChart(input: DotWhiskerInput): string {
  const f: Frame = { width: 720, height: 420, left: 64, right: 24, top: 84, bottom: 56 };
  const pw = f.width - f.left - f.right;
  const ph = f.height - f.top - f.bottom;
  const vals = input.series.flatMap((s) => s.values.filter((v): v is NonNullable<typeof v> => v !== null));
  const dataMax = Math.max(...vals.map((v) => (Number.isFinite(v.hi) ? v.hi : v.v)));
  const dataMin = Math.min(...vals.map((v) => (Number.isFinite(v.lo) ? v.lo : v.v)));
  const yTicks = input.yIsFraction
    ? niceTicks(input.yMin ?? Math.max(0, Math.floor(dataMin * 10) / 10), input.yMax ?? 1, 5)
    : niceTicks(input.yMin ?? 0, input.yMax ?? dataMax * 1.08);
  const y0 = yTicks[0]!;
  const y1 = yTicks[yTicks.length - 1]!;
  const fmtY = tickFormatter(yTicks);
  const sy = (y: number) => f.top + ph - ((Math.min(Math.max(y, y0), y1) - y0) / (y1 - y0)) * ph;
  const band = pw / input.categories.length;
  const nS = input.series.length;
  const offset = (si: number) => (nS === 1 ? 0 : (si - (nS - 1) / 2) * Math.min(26, band / (nS + 1)));
  const fmtV = (v: number) => (input.yIsFraction ? `${(v * 100).toFixed(1)}%` : `${v.toFixed(2)}${input.unit ?? ''}`);

  let body = '';
  for (const t of yTicks) {
    body += `<line class="grid" x1="${f.left}" x2="${f.left + pw}" y1="${sy(t)}" y2="${sy(t)}"/>`;
    body += `<text class="tick" x="${f.left - 8}" y="${sy(t) + 4}" text-anchor="end">${input.yIsFraction ? `${Math.round(t * 100)}%` : fmtY(t)}</text>`;
  }
  body += `<line class="axis" x1="${f.left}" x2="${f.left + pw}" y1="${f.top + ph}" y2="${f.top + ph}"/>`;
  input.categories.forEach((c, ci) => {
    body += `<text class="tick" x="${f.left + band * (ci + 0.5)}" y="${f.top + ph + 18}" text-anchor="middle">${esc(c)}</text>`;
  });
  body += `<text class="axlabel" x="${f.left + pw / 2}" y="${f.height - 14}" text-anchor="middle">${esc(input.xLabel)}</text>`;
  body += `<text class="axlabel" transform="translate(16 ${f.top + ph / 2}) rotate(-90)" text-anchor="middle">${esc(input.yLabel)}</text>`;

  input.series.forEach((s, si) => {
    s.values.forEach((val, ci) => {
      if (!val) return;
      const cx = f.left + band * (ci + 0.5) + offset(si);
      const tip = `${s.name}, ${input.categories[ci]}: ${fmtV(val.v)} (95% CI ${fmtV(val.lo)} to ${fmtV(val.hi)})`;
      if (Number.isFinite(val.lo) && Number.isFinite(val.hi)) {
        body += `<line x1="${cx}" x2="${cx}" y1="${sy(val.lo)}" y2="${sy(val.hi)}" stroke="var(--s${s.slot})" stroke-width="2" stroke-linecap="round"/>`;
        body += `<line x1="${cx - 5}" x2="${cx + 5}" y1="${sy(val.lo)}" y2="${sy(val.lo)}" stroke="var(--s${s.slot})" stroke-width="2" stroke-linecap="round"/>`;
        body += `<line x1="${cx - 5}" x2="${cx + 5}" y1="${sy(val.hi)}" y2="${sy(val.hi)}" stroke="var(--s${s.slot})" stroke-width="2" stroke-linecap="round"/>`;
      }
      body += `<rect class="hit" x="${cx - 10}" y="${Math.min(sy(val.hi), sy(val.v)) - 8}" width="20" height="${Math.abs(sy(val.lo) - sy(val.hi)) + 16}"><title>${esc(tip)}</title></rect>`;
      body += `<circle class="dot" cx="${cx}" cy="${sy(val.v)}" r="5" fill="var(--s${s.slot})" stroke="var(--surface)" stroke-width="2"><title>${esc(tip)}</title></circle>`;
    });
  });
  return wrap(f, header(f, input.title, input.subtitle, input.series) + body, input.title);
}

function wrap(f: Frame, inner: string, label: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${f.width} ${f.height}" width="${f.width}" height="${f.height}" role="img" aria-label="${esc(label)}">${styleBlock()}${inner}</svg>\n`;
}
