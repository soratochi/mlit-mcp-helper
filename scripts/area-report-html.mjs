/**
 * Self-contained HTML renderer for area-report.mjs (no external assets, inline SVG charts).
 * Input is the metrics list produced by extractAreaMetrics().
 */

import { landslideLabel, REINFOLIB_CREDIT, REPORT_ATTRIBUTION, safeHttpUrl } from "./area-report-lib.mjs";

const SERIES = {
  light: ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"],
  dark: ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"],
};

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]);
}

function fmtNum(n) {
  return typeof n === "number" && Number.isFinite(n) ? Math.round(n).toLocaleString("ja-JP") : "-";
}

function niceMax(value) {
  if (!(value > 0)) return 1;
  const pow = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 2.5, 5, 10]) if (step * pow >= value) return step * pow;
  return 10 * pow;
}

function compactYen(n) {
  if (n >= 1e8) return (n / 1e8).toFixed(n >= 1e9 ? 0 : 1) + "億";
  if (n >= 1e4) return (n / 1e4).toFixed(n >= 1e5 ? 0 : 1) + "万";
  return fmtNum(n);
}

/** Single-series horizontal bar chart. rows: [{label, value, tip}] */
export function barChartSvg(rows, { unit, format = fmtNum, emptyText = "データなし" } = {}) {
  const labelW = 130, valueW = 64, barH = 18, gap = 14, top = 8, plotW = 250;
  const width = labelW + plotW + valueW;
  const height = top + rows.length * (barH + gap) + 18;
  const max = niceMax(Math.max(0, ...rows.map((r) => r.value ?? 0)));
  const x = (v) => (v / max) * plotW;
  const parts = [];
  for (const t of [0, 0.5, 1]) {
    const gx = labelW + t * plotW;
    parts.push(`<line class="grid" x1="${gx}" x2="${gx}" y1="${top - 4}" y2="${height - 16}"/>`);
    parts.push(`<text class="axis" x="${gx}" y="${height - 2}" text-anchor="middle">${escapeHtml(format(max * t))}</text>`);
  }
  rows.forEach((r, i) => {
    const y = top + i * (barH + gap);
    parts.push(`<text class="label" x="${labelW - 8}" y="${y + barH / 2 + 4}" text-anchor="end">${escapeHtml(r.label)}</text>`);
    if (r.value == null) {
      parts.push(`<text class="muted" x="${labelW + 4}" y="${y + barH / 2 + 4}">${escapeHtml(emptyText)}</text>`);
      return;
    }
    const w = Math.max(2, x(r.value));
    // 4px rounded data end, square at the baseline.
    const d = `M${labelW},${y}h${w - 4}a4,4 0 0 1 4,4v${barH - 8}a4,4 0 0 1 -4,4h${-(w - 4)}z`;
    parts.push(`<g class="hit" data-tip="${escapeHtml(r.tip)}"><rect x="${labelW}" y="${y - 6}" width="${plotW + valueW}" height="${barH + 12}" fill="transparent"/><path class="bar" d="${d}"/></g>`);
    parts.push(`<text class="value" x="${labelW + w + 6}" y="${y + barH / 2 + 4}">${escapeHtml(format(r.value))}${unit ? escapeHtml(unit) : ""}</text>`);
  });
  return `<svg viewBox="0 0 ${width} ${height}" role="img" width="${width}" height="${height}">${parts.join("")}</svg>`;
}

/** Multi-series line chart on a common index axis. series: [{label, slot, points:[{x, y, tip}]}] */
export function lineChartSvg(series, xs) {
  const left = 44, right = 170, top = 12, bottom = 28, plotW = 560, plotH = 220;
  const width = left + plotW + right, height = top + plotH + bottom;
  const values = series.flatMap((s) => s.points.map((p) => p.y));
  if (values.length === 0) return `<p class="muted">250mメッシュ人口データがありません。</p>`;
  const lo = Math.floor(Math.min(100, ...values) / 10) * 10;
  const hi = Math.ceil(Math.max(100, ...values) / 10) * 10;
  const sx = (v) => left + ((v - xs[0]) / (xs[xs.length - 1] - xs[0])) * plotW;
  const sy = (v) => top + plotH - ((v - lo) / (hi - lo || 1)) * plotH;
  const parts = [];
  const step = (hi - lo) / 4;
  for (let i = 0; i <= 4; i++) {
    const v = lo + step * i;
    parts.push(`<line class="${v === 100 ? "ref" : "grid"}" x1="${left}" x2="${left + plotW}" y1="${sy(v)}" y2="${sy(v)}"/>`);
    parts.push(`<text class="axis" x="${left - 6}" y="${sy(v) + 4}" text-anchor="end">${Math.round(v)}</text>`);
  }
  for (const x of xs) {
    parts.push(`<text class="axis" x="${sx(x)}" y="${height - 8}" text-anchor="middle">${x}</text>`);
  }
  // End labels, nudged apart so they never collide.
  const ends = series.map((s) => ({ s, y: sy(s.points[s.points.length - 1].y) })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) ends[i].y = Math.max(ends[i].y, ends[i - 1].y + 14);
  for (const s of series) {
    const path = s.points.map((p, i) => `${i ? "L" : "M"}${sx(p.x)},${sy(p.y)}`).join("");
    parts.push(`<path class="line s${s.slot}" d="${path}"/>`);
    for (const p of s.points) {
      parts.push(`<g class="hit" data-tip="${escapeHtml(p.tip)}"><circle cx="${sx(p.x)}" cy="${sy(p.y)}" r="12" fill="transparent"/><circle class="dot s${s.slot}" cx="${sx(p.x)}" cy="${sy(p.y)}" r="4"/></g>`);
    }
  }
  for (const { s, y } of ends) {
    const last = s.points[s.points.length - 1];
    parts.push(`<text class="label" x="${left + plotW + 10}" y="${y + 4}">${escapeHtml(s.label)} ${Math.round(last.y)}</text>`);
  }
  return `<svg viewBox="0 0 ${width} ${height}" role="img" width="${width}" height="${height}">${parts.join("")}</svg>`;
}

const POP_YEARS = [2020, 2030, 2050, 2070];

function popSeries(metricsList) {
  return metricsList.flatMap((m, i) => {
    const p = m.pop;
    if (!p || !(p.p2020 > 0)) return [];
    const raw = { 2020: p.p2020, 2030: p.p2030, 2050: p.p2050, 2070: p.p2070 };
    const points = POP_YEARS.filter((y) => Number.isFinite(raw[y])).map((y) => ({
      x: y,
      y: (raw[y] / p.p2020) * 100,
      tip: `${m.target.label} ${y}年: ${fmtNum(raw[y])}人（2020年=100で ${((raw[y] / p.p2020) * 100).toFixed(1)}）`,
    }));
    return points.length > 1 ? [{ label: m.target.label, slot: (i % 8) + 1, points }] : [];
  });
}

function hazardCell(items) {
  return items.length ? items.map((t) => `<span class="flag">⚠ ${escapeHtml(t)}</span>`).join("<br>")
    : `<span class="muted">✓ 該当なし</span>`;
}

export function renderHtml(metricsList, { distance, apis, generatedAt = new Date() }) {
  const landRows = metricsList.map((m) => {
    const lp = m.landPrices[0];
    return {
      label: m.target.label,
      value: lp ? lp.priceNum : null,
      tip: lp ? `${m.target.label}: ${lp.priceText}（前年比 ${lp.yoy} / ${lp.use} / ${lp.location}）` : "",
    };
  });
  const stationRows = metricsList.map((m) => {
    const s = m.stations[0];
    return {
      label: m.target.label,
      value: s ? s.count : null,
      tip: s ? `${s.name}（${s.operator}・${s.line}）: ${fmtNum(s.count)}人/日（${s.countYear}年）` : "",
    };
  });
  const series = popSeries(metricsList);

  const summaryRows = metricsList.map((m) => {
    const lp = m.landPrices[0];
    const st = m.stations[0];
    const z = m.zoning[0];
    const pop = m.pop && m.pop.p2020 > 0 && Number.isFinite(m.pop.p2050)
      ? `${fmtNum(m.pop.p2020)} → ${fmtNum(m.pop.p2050)}（${(((m.pop.p2050 - m.pop.p2020) / m.pop.p2020) * 100).toFixed(1)}%）`
      : "-";
    const prone = Boolean(m.liquefaction && /しやすい/.test(m.liquefaction.note));
    const hazards = [
      ...(prone ? [`液状化: ${m.liquefaction.note}`] : []),
      ...m.floods.map((f) => `洪水: ${f.river} ${f.depthLabel}`),
      ...(m.landslideCount > 0 || m.landslideRestricted
        ? [`土砂災害警戒区域 ${landslideLabel(m.landslideCount, m.landslideRestricted)}`]
        : []),
    ];
    const safeMapUrl = safeHttpUrl(m.mapUrl);
    const name = safeMapUrl
      ? `<a href="${escapeHtml(safeMapUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(m.target.label)}</a>`
      : escapeHtml(m.target.label);
    return `<tr>
      <th scope="row">${name}<div class="muted">${escapeHtml(m.target.jis5 ?? `${m.target.center.lat}, ${m.target.center.lng}`)}</div>${(m.warnings ?? []).includes("SPARSE_MUNICIPALITY_CENTER") ? `<div class="muted">⚠ 代表点の人口が少ない（市街地を表していない可能性）</div>` : ""}</th>
      <td class="num">${lp ? escapeHtml(lp.priceText) + `<div class="muted">前年比 ${escapeHtml(lp.yoy)}</div>` : "-"}</td>
      <td>${st ? escapeHtml(st.name) + `<div class="muted">${fmtNum(st.count)}人/日（${st.countYear}年）</div>` : "-"}</td>
      <td>${z ? escapeHtml(z.name) + `<div class="muted">${escapeHtml(z.bcr)} / ${escapeHtml(z.far)}</div>` : "-"}</td>
      <td class="num">${pop}</td>
      <td class="num">${m.medicalCount}件</td>
      <td>${hazardCell(hazards)}${m.liquefaction && !prone ? `<div class="muted">液状化: ${escapeHtml(m.liquefaction.note)}</div>` : ""}</td>
    </tr>`;
  }).join("");

  const cssVars = (mode) => SERIES[mode].map((c, i) => `--series-${i + 1}:${c};`).join("");
  const slotRules = SERIES.light.map((_, i) =>
    `.line.s${i + 1}{stroke:var(--series-${i + 1})}.dot.s${i + 1}{fill:var(--series-${i + 1})}.sw.s${i + 1}{background:var(--series-${i + 1})}`
  ).join("");
  const legend = series.length >= 2
    ? `<div class="legend">${series.map((s) => `<span><i class="sw s${s.slot}"></i>${escapeHtml(s.label)}</span>`).join("")}</div>`
    : "";

  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>街のワンショット診断＆比較レポート</title>
<style>
.viz-root{color-scheme:light;--surface-1:#ffffff;--surface-2:#f6f6f4;--text-primary:#191919;--text-secondary:#666666;--grid:#e4e4e4;--warn:#b45309;${cssVars("light")}}
@media (prefers-color-scheme:dark){.viz-root{color-scheme:dark;--surface-1:#191919;--surface-2:#222222;--text-primary:#efefef;--text-secondary:#9c9c9c;--grid:#333333;--warn:#f59e0b;${cssVars("dark")}}}
*{box-sizing:border-box}
body{margin:0;font-family:system-ui,-apple-system,"Hiragino Sans","Yu Gothic UI",sans-serif;}
.viz-root{background:var(--surface-2);color:var(--text-primary);min-height:100vh;padding:32px 20px;line-height:1.6}
main{max-width:1080px;margin:0 auto}
h1{font-size:1.6rem;margin:0 0 4px}
h2{font-size:1.1rem;margin:0 0 4px}
.meta,.muted{color:var(--text-secondary);font-size:.85rem}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(420px,1fr));gap:16px;margin:20px 0}
.card{background:var(--surface-1);border-radius:12px;padding:18px 20px;box-shadow:0 1px 2px rgba(0,0,0,.06)}
.card p.note{margin:0 0 10px}
svg{max-width:100%;height:auto;display:block}
svg text{font-size:12px;fill:var(--text-primary)}
svg .axis,svg .muted{fill:var(--text-secondary);font-size:11px}
svg .value{font-variant-numeric:tabular-nums}
svg .grid{stroke:var(--grid);stroke-width:1}
svg .ref{stroke:var(--text-secondary);stroke-width:1;stroke-dasharray:3 3}
svg .bar{fill:var(--series-1)}
svg .line{fill:none;stroke-width:2}
svg .dot{stroke:var(--surface-1);stroke-width:2}
svg .hit{cursor:default}
svg .hit:hover .bar{opacity:.85}
${slotRules}
.legend{display:flex;flex-wrap:wrap;gap:14px;font-size:.85rem;margin-bottom:6px}
.legend i{display:inline-block;width:12px;height:12px;border-radius:3px;margin-right:6px;vertical-align:-1px}
table{width:100%;border-collapse:collapse;font-size:.9rem}
th,td{text-align:left;padding:10px 8px;border-bottom:1px solid var(--grid);vertical-align:top}
thead th{font-size:.8rem;color:var(--text-secondary);font-weight:600}
td.num{font-variant-numeric:tabular-nums}
.flag{color:var(--warn)}
a{color:var(--series-1)}
.scroll{overflow-x:auto}
#tip{position:fixed;pointer-events:none;background:var(--text-primary);color:var(--surface-1);padding:6px 10px;border-radius:6px;font-size:.8rem;max-width:320px;opacity:0;transition:opacity .1s}
footer{margin-top:24px}
</style>
</head>
<body>
<div class="viz-root">
<main>
<h1>街のワンショット診断＆比較レポート</h1>
<div class="meta">生成: ${escapeHtml(generatedAt.toISOString())} ／ 国土交通省 不動産情報ライブラリ API ${escapeHtml(apis.join(", "))} ／ 検索半径 ${distance}m（地価・駅・医療・土砂は代表点からの半径、ほかは代表点を含む区域）</div>

<div class="grid2">
  <section class="card">
    <h2>最高地価（地価公示・地価調査）</h2>
    <p class="note muted">半径 ${distance}m 内の最高価格地点（円/m²）</p>
    ${barChartSvg(landRows, { unit: "", format: compactYen })}
  </section>
  <section class="card">
    <h2>最寄りの主要駅 乗降客数</h2>
    <p class="note muted">半径 ${distance}m 内で最も多い駅（人/日）</p>
    ${barChartSvg(stationRows, { format: compactYen, emptyText: `${distance}m 内に駅なし` })}
  </section>
</div>

<section class="card">
  <h2>将来推計人口（250m メッシュ、2020年 = 100）</h2>
  <p class="note muted">代表点を含む 250m メッシュの推計。実人数はホバーで確認できます。</p>
  ${legend}
  ${lineChartSvg(series, POP_YEARS)}
</section>

<section class="card" style="margin-top:16px">
  <h2>横並び比較</h2>
  <div class="scroll"><table>
    <thead><tr><th>エリア</th><th>最高地価</th><th>最多乗降駅</th><th>用途地域（建ぺい率/容積率）</th><th>250m人口 2020→2050</th><th>医療機関</th><th>ハザード</th></tr></thead>
    <tbody>${summaryRows}</tbody>
  </table></div>
</section>

<footer class="muted"><p>${escapeHtml(REINFOLIB_CREDIT)}</p><p>${escapeHtml(REPORT_ATTRIBUTION)}</p><p>代表点 1 地点の周辺データであり、自治体全域の統計ではありません。重要事項説明等には使えない参考情報です。</p></footer>
</main>
</div>
<div id="tip" role="tooltip"></div>
<script>
const tip=document.getElementById("tip");
document.querySelectorAll(".hit").forEach(el=>{
  el.addEventListener("mousemove",e=>{tip.textContent=el.dataset.tip;tip.style.opacity=1;
    tip.style.left=Math.min(e.clientX+14,innerWidth-tip.offsetWidth-8)+"px";tip.style.top=(e.clientY+14)+"px";});
  el.addEventListener("mouseleave",()=>{tip.style.opacity=0;});
});
</script>
</body>
</html>
`;
}
