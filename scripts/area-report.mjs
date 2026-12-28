#!/usr/bin/env node
/**
 * 街のワンショット診断カード & 複数エリア横並び比較レポート生成ツール
 * （企画 A + 企画 B の実装版）
 *
 * 使い方:
 *   npm run area:report -- "東京都北区" "横浜市西区" "愛知県春日井市"
 *   node scripts/area-report.mjs "東京都北区" "東京駅@35.6812,139.7671" --out docs/sample-area-report.md
 *   npm run area:report -- "東京都北区" "横浜市西区" --html .cache/area-report.html
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { latLngToMesh } from "../dist/spatial/mesh.js";
import { getMunicipalityResolver } from "../dist/spatial/resolve.js";
import { compactMlitResponse } from "../dist/proxy/compact.js";
import { MlitUpstreamClient } from "../dist/proxy/upstream.js";
import { restrictUpstreamPayload } from "../dist/proxy/commercial.js";
import { renderHtml } from "./area-report-html.mjs";
import {
  defaultTargetYear,
  landslideLabel,
  latestPassengerCount,
  REINFOLIB_CREDIT,
  REPORT_ATTRIBUTION,
  safeHttpUrl,
} from "./area-report-lib.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");

// 診断カード用 8 レイヤー:
// 3:地価公示, 5:用途地域, 11:医療機関, 13:将来推計人口250m, 15:駅別乗降客数,
// 25:液状化傾向, 26:洪水浸水想定(最大規模), 29:土砂災害警戒区域
const DIAGNOSIS_APIS = [3, 5, 11, 13, 15, 25, 26, 29];

// Below this 250m-mesh population, a municipality's geometric center likely sits in
// mountains, water or farmland and says little about where people live.
const SPARSE_CENTER_POPULATION = 100;

const FLOOD_RANK_LABELS = {
  1: "0.5m未満",
  2: "0.5〜3.0m",
  3: "3.0〜5.0m",
  4: "5.0〜10.0m",
  5: "10.0〜20.0m",
  6: "20.0m以上",
};

function loadDotEnv(envPath) {
  if (!fs.existsSync(envPath)) return;
  for (const rawLine of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = val;
  }
}

function ensureDefaultUpstreamEnv() {
  if (process.env.MLIT_MCP_URL || process.env.MLIT_MCP_COMMAND) return;
  const siblingDir = path.resolve(PROJECT_ROOT, "../mlit-geospatial-mcp");
  const pyWin = path.join(siblingDir, ".venv/Scripts/python.exe");
  const pyUnix = path.join(siblingDir, ".venv/bin/python");
  const serverPy = path.join(siblingDir, "src/server.py");
  const py = fs.existsSync(pyWin) ? pyWin : fs.existsSync(pyUnix) ? pyUnix : null;
  if (py && fs.existsSync(serverPy)) {
    process.env.MLIT_MCP_COMMAND = py;
    process.env.MLIT_MCP_ARGS_JSON = JSON.stringify([serverPy]);
    process.env.MLIT_MCP_ENV_JSON =
      process.env.MLIT_MCP_ENV_JSON ||
      JSON.stringify({ PYTHONUNBUFFERED: "1", LOG_LEVEL: "WARNING" });
  }
}

function parseArgs(argv) {
  const targets = [];
  let outPath = path.join(PROJECT_ROOT, ".cache/area-report.md");
  let distance = 425;
  let bypassCache = false;
  let htmlPath = null;
  let year = defaultTargetYear();

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out" && argv[i + 1]) {
      outPath = path.resolve(argv[++i]);
    } else if (a === "--distance" && argv[i + 1]) {
      distance = Math.min(425, Math.max(1, Number(argv[++i])));
    } else if (a === "--html" && argv[i + 1]) {
      htmlPath = path.resolve(argv[++i]);
    } else if (a === "--year" && argv[i + 1]) {
      year = Number(argv[++i]);
    } else if (a === "--bypass-cache") {
      bypassCache = true;
    } else if (!a.startsWith("--")) {
      targets.push(a);
    }
  }

  if (targets.length === 0) {
    targets.push("東京都北区", "横浜市西区", "愛知県春日井市");
  }
  return { targets, outPath, distance, bypassCache, htmlPath, year };
}

function resolveTarget(rawQuery, resolver) {
  // Custom coordinate syntax: "ラベル@lat,lng"
  const coordMatch = rawQuery.match(/^(.+)@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/);
  if (coordMatch) {
    const label = coordMatch[1].trim();
    const lat = Number(coordMatch[2]);
    const lng = Number(coordMatch[3]);
    return {
      query: rawQuery,
      label,
      jis5: null,
      center: { lat, lng },
      mesh3: latLngToMesh(lat, lng).mesh3,
      pointSource: "user_point",
    };
  }

  const res = resolver.resolve(rawQuery);
  if (res.status === "resolved") {
    const m = res.municipality;
    return {
      query: rawQuery,
      label: m.fullName,
      jis5: m.jis5,
      center: m.center,
      mesh3: m.mesh.mesh3,
      pointSource: "municipality_center",
    };
  }

  if (res.status === "ambiguous") {
    const sample = res.candidates
      .slice(0, 5)
      .map((c) => `${c.fullName}(${c.jis5})`)
      .join(", ");
    throw new Error(`"${rawQuery}" は複数候補があります (${res.totalCandidates}件): ${sample}`);
  }
  throw new Error(`"${rawQuery}" に一致する自治体が見つかりませんでした`);
}

function findLayer(apiResults, keyword) {
  const entry = (apiResults || []).find(
    (item) => item && typeof item.file_name === "string" && item.file_name.includes(keyword)
  );
  return entry?.data?.features ?? [];
}

function parsePriceNumber(priceStr) {
  if (typeof priceStr === "number") return priceStr;
  if (typeof priceStr !== "string") return null;
  const digits = priceStr.replace(/[^0-9]/g, "");
  return digits ? Number(digits) : null;
}

function fmtNum(n) {
  if (typeof n !== "number" || !Number.isFinite(n)) return "-";
  return Math.round(n).toLocaleString("ja-JP");
}

function fmtBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function extractAreaMetrics(target, upstreamRes, compacted) {
  const data = upstreamRes.payload?.data ?? {};
  const results = Array.isArray(data.api_results) ? data.api_results : [];

  // 1. 地価公示・地価調査 (API 3)
  const landFeats = findLayer(results, "地価公示");
  const landPrices = landFeats
    .map((f) => {
      const p = f.properties ?? {};
      return {
        priceNum: parsePriceNumber(p.u_current_years_price_ja),
        priceText: p.u_current_years_price_ja || "-",
        yoy: p.year_on_year_change_rate ? `${p.year_on_year_change_rate}%` : "-",
        use: p.use_category_name_ja || p.regulations_use_category_name_ja || "-",
        location: p.location || p.location_number_ja || "-",
        station: p.nearest_station_name_ja || "-",
        dist: p.u_road_distance_to_nearest_station_name_ja || "-",
        year: p.target_year_name_ja || "",
      };
    })
    .filter((x) => x.priceNum !== null)
    .sort((a, b) => b.priceNum - a.priceNum);

  // 2. 用途地域 (API 5)
  const zoningFeats = findLayer(results, "用途地域");
  const zoning = zoningFeats.map((f) => {
    const p = f.properties ?? {};
    return {
      name: p.use_area_ja || "-",
      bcr: p.u_building_coverage_ratio_ja || "-",
      far: p.u_floor_area_ratio_ja || "-",
    };
  });

  // 3. 駅別乗降客数 (API 15)
  const stationFeats = findLayer(results, "駅別乗降客数");
  const stationMap = new Map();
  for (const f of stationFeats) {
    const p = f.properties ?? {};
    const name = p.S12_001_ja || "不明";
    const line = p.S12_003_ja || "";
    const operator = p.S12_002_ja || "";
    const { year: countYear, count } = latestPassengerCount(p);
    const count2019 = Number(p["2019_passenger_count"] ?? 0);
    // Shared stations list secondary lines with 0 passengers; they add noise, not information.
    if (!(count > 0)) continue;
    const key = `${name}:${line}`;
    if (!stationMap.has(key) || count > stationMap.get(key).count) {
      stationMap.set(key, { name, operator, line, count, countYear, count2019 });
    }
  }
  const stations = [...stationMap.values()].sort((a, b) => b.count - a.count);

  // 4. 医療機関 (API 11)
  const medicalFeats = findLayer(results, "医療機関");
  const medicalSorted = [...medicalFeats].sort((a, b) => {
    const aHosp = a.properties?.P04_001_name_ja === "病院" ? 0 : 1;
    const bHosp = b.properties?.P04_001_name_ja === "病院" ? 0 : 1;
    return aHosp - bHosp;
  });
  const medicalNames = medicalSorted
    .map((f) => {
      const p = f.properties ?? {};
      const name = p.P04_002_ja || p.P04_002 || p.name || p.facility_name;
      if (!name) return null;
      const cleanName = String(name).replace(/\u3000+/g, " ").trim();
      return p.P04_001_name_ja === "病院" ? `${cleanName}[病院]` : cleanName;
    })
    .filter(Boolean);

  // 5. 将来推計人口 250m メッシュ (API 13)
  const popFeats = findLayer(results, "将来推計人口");
  const popProps = popFeats[0]?.properties ?? null;
  const pop = popProps
    ? {
        meshId: popProps.MESH_ID || "-",
        p2020: Number(popProps.PTN_2020 ?? NaN),
        p2030: Number(popProps.PTN_2030 ?? NaN),
        p2050: Number(popProps.PTN_2050 ?? NaN),
        p2070: Number(popProps.PTN_2070 ?? NaN),
        elderly2025: Number(popProps.RTC_2025 ?? NaN),
        elderly2050: Number(popProps.RTC_2050 ?? NaN),
      }
    : null;

  // 6. 液状化発生傾向 (API 25)
  const liqFeats = findLayer(results, "液状化");
  const liqProps = liqFeats[0]?.properties ?? null;
  const liquefaction = liqProps
    ? {
        topo: liqProps.topographic_classification_name_ja || "-",
        note: liqProps.note || "-",
        level: liqProps.liquefaction_tendency_level ?? "-",
      }
    : null;

  // 7. 洪水浸水想定区域 (API 26)
  const floodFeats = findLayer(results, "洪水浸水");
  const floods = floodFeats.map((f) => {
    const p = f.properties ?? {};
    const rank = Number(p.A31a_205 ?? 0);
    return {
      river: p.A31a_202 || "不明河川",
      office: p.A31a_204 || "",
      rank,
      depthLabel: FLOOD_RANK_LABELS[rank] || `ランク${rank || "不明"}`,
    };
  });

  // 8. 土砂災害警戒区域 (API 29)
  const landslideFeats = findLayer(results, "土砂災害");
  const landslideRestricted = results.some(
    (item) => typeof item?.file_name === "string" && item.file_name.includes("土砂災害") && item.restricted
  );

  const rawBytes = compacted.rawBytes;
  const outBytes = compacted.spilled ? null : compacted.bytes;
  const reduction =
    outBytes !== null && rawBytes > 0
      ? `${(((rawBytes - outBytes) / rawBytes) * 100).toFixed(1)}%`
      : "spilled";

  const sparseCenter = target.pointSource === "municipality_center" &&
    pop !== null && Number.isFinite(pop.p2020) && pop.p2020 < SPARSE_CENTER_POPULATION;

  return {
    target,
    warnings: sparseCenter ? ["SPARSE_MUNICIPALITY_CENTER"] : [],
    fromCache: upstreamRes.fromCache,
    mapUrl: safeHttpUrl(data.map_url),
    rawBytes,
    outBytes,
    spilled: compacted.spilled,
    reduction,
    landPrices,
    zoning,
    stations,
    medicalCount: medicalFeats.length,
    medicalNames: medicalNames.slice(0, 5),
    pop,
    liquefaction,
    floods,
    landslideCount: landslideFeats.length,
    landslideRestricted,
  };
}

function renderMarkdown(metricsList, distance, year) {
  const lines = [];
  lines.push("# 街のワンショット診断＆比較レポート（MLIT Geospatial MCP）");
  lines.push("");
  lines.push(`- 生成日時: ${new Date().toISOString()}`);
  lines.push(`- 対象レイヤー: \`get_multi_api\`（API \`${DIAGNOSIS_APIS.join(", ")}\` / 検索半径 \`${distance}m\` / 地価の対象年 \`${year}\`）`);
  lines.push("");

  // 横並び比較テーブル
  lines.push("## 1. 横並び比較サマリー");
  lines.push("");
  lines.push(
    "| エリア | JIS5 | 代表地価（前年比） | 最寄駅（2024乗降客数） | 用途地域（建/容） | 250m人口 2020→2050 | 液状化傾向 | 洪水浸水想定 | 土砂警戒 | 医療機関 | 圧縮実績 |"
  );
  lines.push(
    "| --- | :---: | --- | --- | --- | --- | --- | --- | :---: | :---: | --- |"
  );

  for (const m of metricsList) {
    const topLand = m.landPrices[0]
      ? `${m.landPrices[0].priceText} (${m.landPrices[0].yoy})`
      : "データなし";
    const topStation = m.stations[0]
      ? `${m.stations[0].name} (${fmtNum(m.stations[0].count)}人)`
      : "425m内なし";
    const z = m.zoning[0]
      ? `${m.zoning[0].name} (${m.zoning[0].bcr}/${m.zoning[0].far})`
      : "-";
    let popStr = "-";
    if (m.pop && Number.isFinite(m.pop.p2020) && Number.isFinite(m.pop.p2050) && m.pop.p2020 > 0) {
      const diffPct = (((m.pop.p2050 - m.pop.p2020) / m.pop.p2020) * 100).toFixed(1);
      const sign = Number(diffPct) >= 0 ? "+" : "";
      popStr = `${fmtNum(m.pop.p2020)}→${fmtNum(m.pop.p2050)} (${sign}${diffPct}%)`;
    }
    const liqStr = m.liquefaction ? `${m.liquefaction.note} (${m.liquefaction.topo})` : "対象外/なし";
    const floodStr =
      m.floods.length > 0
        ? m.floods.map((f) => `${f.river}:${f.depthLabel}`).join(" / ")
        : "想定なし";
    const lsStr = landslideLabel(m.landslideCount, m.landslideRestricted);
    const compactStr = m.spilled
      ? `${fmtBytes(m.rawBytes)}→spilled`
      : `${fmtBytes(m.rawBytes)}→${fmtBytes(m.outBytes)} (${m.reduction})`;

    lines.push(
      `| **${m.target.label}**${m.warnings.length > 0 ? " ⚠" : ""} | \`${m.target.jis5 ?? "-"}\` | ${topLand} | ${topStation} | ${z} | ${popStr} | ${liqStr} | ${floodStr} | ${lsStr} | ${m.medicalCount}件 | ${compactStr} |`
    );
  }
  lines.push("");

  // 個別診断カード
  lines.push("## 2. エリア別ワンショット診断カード");
  lines.push("");

  for (const m of metricsList) {
    lines.push(`### ${m.target.label}`);
    if (m.warnings.includes("SPARSE_MUNICIPALITY_CENTER")) {
      lines.push(
        "- **⚠ 注意**: 自治体の代表点（面積上の中心）周辺は人口が少なく、市街地の様子を表していない可能性があります。駅や市役所などを `ラベル@緯度,経度` で指定して再確認してください。"
      );
    }
    lines.push(
      `- **基本位置**: JIS \`${m.target.jis5 ?? "-"}\` / 座標 \`(${m.target.center.lat}, ${m.target.center.lng})\` / 3次メッシュ \`${m.target.mesh3}\``
    );

    if (m.landPrices.length > 0) {
      const lp = m.landPrices[0];
      lines.push(
        `- **資産性（地価公示・調査 ${m.landPrices.length}件）**: 最高 **${lp.priceText}**（前年比 ${lp.yoy} / ${lp.use} / ${lp.location} / ${lp.station}駅 ${lp.dist}）`
      );
    } else {
      lines.push(`- **資産性（地価公示・調査）**: 半径 ${distance}m 以内に該当ポイントなし`);
    }

    if (m.stations.length > 0) {
      const stList = m.stations
        .slice(0, 3)
        .map((s) => {
          const recov =
            s.count2019 > 0 ? ` / 2019比 ${((s.count / s.count2019) * 100).toFixed(0)}%` : "";
          return `${s.name}（${s.operator}・${s.line}: ${fmtNum(s.count)}人/日（${s.countYear}年）${recov}）`;
        })
        .join("、");
      lines.push(`- **交通（駅別乗降客数）**: ${stList}`);
    } else {
      lines.push(`- **交通（駅別乗降客数）**: 半径 ${distance}m 以内に該当駅なし`);
    }

    lines.push(
      `- **医療インフラ**: 半径 ${distance}m 以内に **${m.medicalCount} 件**` +
        (m.medicalNames.length > 0 ? `（例: ${m.medicalNames.join("、")}）` : "")
    );

    if (m.zoning.length > 0) {
      lines.push(
        `- **都市計画（用途地域）**: ${m.zoning.map((z) => `${z.name}（建ぺい率 ${z.bcr} / 容積率 ${z.far}）`).join("、")}`
      );
    }

    if (m.pop) {
      const e25 = Number.isFinite(m.pop.elderly2025) ? `${(m.pop.elderly2025 * 100).toFixed(1)}%` : "-";
      const e50 = Number.isFinite(m.pop.elderly2050) ? `${(m.pop.elderly2050 * 100).toFixed(1)}%` : "-";
      lines.push(
        `- **将来推計人口（250mメッシュ \`${m.pop.meshId}\`）**: 2020年 ${fmtNum(m.pop.p2020)}人 → 2030年 ${fmtNum(m.pop.p2030)}人 → 2050年 ${fmtNum(m.pop.p2050)}人 → 2070年 ${fmtNum(m.pop.p2070)}人（65歳以上比率: 2025年 ${e25} → 2050年 ${e50}）`
      );
    }

    const hazardParts = [];
    if (m.liquefaction) {
      hazardParts.push(`液状化: ${m.liquefaction.note}（地形: ${m.liquefaction.topo} / Lv.${m.liquefaction.level}）`);
    }
    if (m.floods.length > 0) {
      hazardParts.push(
        `洪水浸水想定: ${m.floods.map((f) => `${f.river} ${f.depthLabel}`).join("・")}`
      );
    } else {
      hazardParts.push("洪水浸水想定: 該当なし");
    }
    hazardParts.push(`土砂災害警戒区域: ${landslideLabel(m.landslideCount, m.landslideRestricted, "該当なし")}`);
    lines.push(`- **防災・地盤ハザード**: ${hazardParts.join(" / ")}`);

    lines.push(
      `- **MCP 圧縮実績**: 生データ ${fmtBytes(m.rawBytes)} → ${
        m.spilled ? "Spill-to-Disk" : `${fmtBytes(m.outBytes)}（**${m.reduction} 削減**）`
      } / キャッシュ: \`${m.fromCache}\``
    );
    const safeMapUrl = safeHttpUrl(m.mapUrl);
    if (safeMapUrl) {
      const mdUrl = safeMapUrl.replace(/[()]/g, (c) => (c === "(" ? "%28" : "%29"));
      lines.push(`- **不動産情報ライブラリ地図**: [公式マップで開く](${mdUrl})`);
    }
    lines.push("");
  }

  lines.push("## 出典");
  lines.push("");
  lines.push(`- ${REINFOLIB_CREDIT}`);
  lines.push(`- ${REPORT_ATTRIBUTION}`);
  lines.push("- 代表点 1 地点の周辺データであり、自治体全域の統計ではありません。重要事項説明等には使えない参考情報です。");
  lines.push("");

  return `${lines.join("\n")}\n`;
}

async function main() {
  loadDotEnv(path.join(PROJECT_ROOT, ".env"));
  ensureDefaultUpstreamEnv();

  if (!process.env.LIBRARY_API_KEY && !process.env.MLIT_MCP_URL) {
    throw new Error("LIBRARY_API_KEY が未設定です。.env に設定してから再実行してください。");
  }

  const { targets, outPath, distance, bypassCache, htmlPath, year } = parseArgs(process.argv.slice(2));
  const resolver = getMunicipalityResolver();
  const resolvedTargets = targets.map((t) => resolveTarget(t, resolver));

  const upstream = new MlitUpstreamClient();
  const metricsList = [];

  try {
    for (const target of resolvedTargets) {
      console.error(`[area:report] Fetching ${target.label} (${target.center.lat}, ${target.center.lng}) ...`);
      const args = {
        lat: target.center.lat,
        lon: target.center.lng,
        target_apis: DIAGNOSIS_APIS,
        distance,
        year,
        save_file: false,
        ...(target.jis5 ? { administrative_area_code: [target.jis5] } : {}),
      };
      const fetched = await upstream.callTool("get_multi_api", args, { bypassCache });
      // Withhold data that may not be used commercially before it reaches the report.
      const upstreamRes = { ...fetched, payload: restrictUpstreamPayload(fetched.payload).payload };
      const compacted = compactMlitResponse(upstreamRes.payload, {
        geometryMode: "centroid",
        maxItems: 20,
        // Only used to report compaction stats; the report itself reads the raw payload.
        maxBytes: 64000,
        writeSpillFile: () => {},
      });
      metricsList.push(extractAreaMetrics(target, upstreamRes, compacted));
    }
  } finally {
    await upstream.close();
  }

  const md = renderMarkdown(metricsList, distance, year);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, md, "utf8");
  console.log(md);
  console.error(`[area:report] Saved report to ${outPath}`);
  if (htmlPath) {
    fs.mkdirSync(path.dirname(htmlPath), { recursive: true });
    fs.writeFileSync(htmlPath, renderHtml(metricsList, { distance, apis: DIAGNOSIS_APIS }), "utf8");
    console.error(`[area:report] Saved HTML report to ${htmlPath}`);
  }
}

main().catch((err) => {
  console.error("[area:report] Error:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
