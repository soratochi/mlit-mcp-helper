#!/usr/bin/env node
/**
 * キー到着後に一発で上流 MLIT Geospatial MCP（mlit-geospatial-mcp）との
 * 実接続・データ取得・圧縮率・キャッシュ動作を検証するスクリプト。
 *
 * 使い方:
 *   1. .env に LIBRARY_API_KEY=取得したキー を保存する
 *   2. npm run smoke:live
 *
 * オプション:
 *   node scripts/live-smoke.mjs --area "東京都北区" --apis "5,13,25,26" --distance 425
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getMunicipalityResolver } from "../dist/spatial/resolve.js";
import { compactMlitResponse } from "../dist/proxy/compact.js";
import { MlitUpstreamClient } from "../dist/proxy/upstream.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");

function loadDotEnv(envPath) {
  if (!fs.existsSync(envPath)) return false;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
  return true;
}

function parseCli(argv) {
  const opts = {
    area: "東京都北区",
    pointApis: [3, 15], // 地価公示 + 駅別乗降客数
    polygonApis: [5, 13, 25, 26], // 用途地域 + 将来推計人口250m + 液状化 + 洪水浸水想定
    distance: 425,
    maxBytes: Number.parseInt(process.env.MLIT_MAX_BYTES || "12000", 10) || 12000,
    maxItems: Number.parseInt(process.env.MLIT_MAX_ITEMS || "20", 10) || 20,
    bypassCache: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === "--area" && v) {
      opts.area = v;
      i++;
    } else if (k === "--apis" && v) {
      opts.polygonApis = v
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= 30);
      i++;
    } else if (k === "--distance" && v) {
      opts.distance = Math.min(425, Math.max(1, Number(v)));
      i++;
    } else if (k === "--max-bytes" && v) {
      opts.maxBytes = Math.max(256, Number(v));
      i++;
    } else if (k === "--bypass-cache") {
      opts.bypassCache = true;
    }
  }
  return opts;
}

function ensureDefaultUpstreamEnv() {
  if (process.env.MLIT_MCP_URL || process.env.MLIT_MCP_COMMAND) return;

  const siblingDir = path.resolve(PROJECT_ROOT, "../mlit-geospatial-mcp");
  const pyWin = path.join(siblingDir, ".venv/Scripts/python.exe");
  const pyUnix = path.join(siblingDir, ".venv/bin/python");
  const serverPy = path.join(siblingDir, "src/server.py");

  const pythonCmd = fs.existsSync(pyWin) ? pyWin : fs.existsSync(pyUnix) ? pyUnix : null;
  if (pythonCmd && fs.existsSync(serverPy)) {
    process.env.MLIT_MCP_COMMAND = pythonCmd;
    process.env.MLIT_MCP_ARGS_JSON = JSON.stringify([serverPy]);
    process.env.MLIT_MCP_ENV_JSON =
      process.env.MLIT_MCP_ENV_JSON ||
      JSON.stringify({ PYTHONUNBUFFERED: "1", LOG_LEVEL: "WARNING" });
  }
}

function fmtBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function reductionPct(rawBytes, compactedBytes) {
  if (!rawBytes) return "0.0%";
  return `${(((rawBytes - compactedBytes) / rawBytes) * 100).toFixed(1)}%`;
}

async function main() {
  const envPath = path.join(PROJECT_ROOT, ".env");
  const envLoaded = loadDotEnv(envPath);
  ensureDefaultUpstreamEnv();

  const opts = parseCli(process.argv.slice(2));
  const reportLines = [];
  const log = (line = "") => {
    console.log(line);
    reportLines.push(line);
  };

  log("# MLIT MCP Helper Live Smoke Report");
  log(`- Timestamp: ${new Date().toISOString()}`);
  log(`- .env loaded: ${envLoaded ? envPath : "no (.env not found)"}`);
  log(`- Upstream: ${process.env.MLIT_MCP_URL || process.env.MLIT_MCP_COMMAND || "(not configured)"}`);
  log("");

  // Step 1: Local municipality resolution
  const resolver = getMunicipalityResolver();
  const resolved = resolver.resolve(opts.area);
  if (resolved.status !== "resolved") {
    console.error(`Area "${opts.area}" did not resolve uniquely:`, JSON.stringify(resolved, null, 2));
    process.exit(1);
  }
  const muni = resolved.municipality;
  log("## 1. Local Spatial Resolution (`resolve_area`)");
  log(`- Query: \`${opts.area}\` -> **${muni.fullName}** (JIS: \`${muni.jis5}\`)`);
  log(`- Center: \`lat=${muni.center.lat}, lng=${muni.center.lng}\` / 3rd mesh: \`${muni.mesh.mesh3}\``);
  log("");

  // Step 2: Upstream connection & tool list (Test 0)
  const upstream = new MlitUpstreamClient();
  try {
    const t0 = Date.now();
    const tools = await upstream.listTools(true);
    const listMs = Date.now() - t0;
    log("## 2. Upstream Connection (`mlit_list_tools`)");
    log(`- Connected in ${listMs} ms, tools: ${tools.map((t) => `\`${t.name}\``).join(", ")}`);
    log("");

    if (!process.env.LIBRARY_API_KEY && !process.env.MLIT_MCP_URL) {
      log("## 3. Live API Data Test — Skipped (`LIBRARY_API_KEY` not set)");
      log("");
      log("不動産情報ライブラリの API キーが届いたら、以下を `.env` に保存して再実行してください:");
      log("```env");
      log("LIBRARY_API_KEY=ここに届いたAPIキー");
      log("```");
      log("その後 `npm run smoke:live` を実行すると、実データ取得・圧縮率計測・キャッシュ検証まで自動完了します。");
      return;
    }

    // Step 3: Point/Line API test (API 3: 地価公示, API 15: 駅別乗降客数)
    log(`## 3. Point / Line API Test (\`target_apis=${JSON.stringify(opts.pointApis)}\`)`);
    const pointArgs = {
      lat: muni.center.lat,
      lon: muni.center.lng,
      target_apis: opts.pointApis,
      distance: opts.distance,
      save_file: false,
    };

    const t1 = Date.now();
    const pointRes = await upstream.callTool("get_multi_api", pointArgs, {
      bypassCache: opts.bypassCache,
    });
    const pointMs = Date.now() - t1;

    const pointCompact = compactMlitResponse(pointRes.payload, {
      geometryMode: "centroid",
      maxItems: opts.maxItems,
      maxBytes: opts.maxBytes,
    });

    log(`- Elapsed: ${pointMs} ms (fromCache=${pointRes.fromCache}, isError=${pointRes.isError}, isJson=${pointRes.isJson})`);
    if (pointCompact.spilled) {
      log(`- Raw: ${fmtBytes(pointCompact.rawBytes)} -> **SPILLED** to \`${pointCompact.savedPath}\``);
    } else {
      log(
        `- Raw: ${fmtBytes(pointCompact.rawBytes)} -> Compacted (centroid): ${fmtBytes(pointCompact.bytes)} (reduction: **${reductionPct(pointCompact.rawBytes, pointCompact.bytes)}**)`
      );
    }
    log("");

    // Step 4: Cache hit verification with reordered keys
    const tCache = Date.now();
    const reorderedArgs = {
      save_file: false,
      distance: opts.distance,
      target_apis: opts.pointApis,
      lon: muni.center.lng,
      lat: muni.center.lat,
    };
    const cacheRes = await upstream.callTool("get_multi_api", reorderedArgs);
    const cacheMs = Date.now() - tCache;
    log("## 4. Disk Cache Hit Test (Reordered Argument Keys)");
    log(`- fromCache: **${cacheRes.fromCache}** (${cacheMs} ms vs ${pointMs} ms)`);
    log("");

    // Step 5: Polygon-heavy API compaction comparison across all 4 geometry modes
    log(`## 5. Polygon-Heavy API Compaction Benchmark (\`target_apis=${JSON.stringify(opts.polygonApis)}\`)`);
    const polyArgs = {
      lat: muni.center.lat,
      lon: muni.center.lng,
      target_apis: opts.polygonApis,
      administrative_area_code: [muni.jis5],
      save_file: false,
    };

    const t2 = Date.now();
    const polyRes = await upstream.callTool("get_multi_api", polyArgs, {
      bypassCache: opts.bypassCache,
    });
    const polyMs = Date.now() - t2;

    log(`- Elapsed: ${polyMs} ms (fromCache=${polyRes.fromCache}, isError=${polyRes.isError})`);
    log("");
    log("| geometryMode | rawBytes | outputBytes | reduction | fallback | spilled |");
    log("| --- | ---: | ---: | ---: | :---: | :---: |");

    for (const mode of ["rounded", "bbox", "centroid", "none"]) {
      const c = compactMlitResponse(polyRes.payload, {
        geometryMode: mode,
        maxItems: opts.maxItems,
        maxBytes: opts.maxBytes,
      });
      if (c.spilled) {
        log(`| \`${mode}\` | ${fmtBytes(c.rawBytes)} | spilled (\`${path.basename(c.savedPath)}\`) | - | ${c.fallbackApplied} | **true** |`);
      } else {
        log(
          `| \`${mode}\` | ${fmtBytes(c.rawBytes)} | ${fmtBytes(c.bytes)} | **${reductionPct(c.rawBytes, c.bytes)}** | ${c.fallbackApplied} | false |`
        );
      }
    }
    log("");

    const outPath = path.join(PROJECT_ROOT, ".cache/live-smoke-report.md");
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, `${reportLines.join("\n")}\n`, "utf8");
    console.error(`[smoke:live] Saved report to ${outPath}`);
  } finally {
    await upstream.close();
  }
}

main().catch((err) => {
  console.error("[smoke:live] Failed:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
