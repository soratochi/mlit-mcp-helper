#!/usr/bin/env node
/**
 * 国土数値情報 N03（GeoJSON / GeoJSONL）から data/municipalities.min.json を生成する。
 * 外部パッケージ不要（Node.js 20+ 標準モジュールのみ）。
 *
 * 実行例:
 *   node scripts/build-municipality-dict.mjs \
 *     --input raw/n03 \
 *     --output data/municipalities.min.json \
 *     --source "MLIT N03"
 */
import { createReadStream } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

export const PREFS = [
  "北海道", "青森県", "岩手県", "宮城県", "秋田県", "山形県", "福島県",
  "茨城県", "栃木県", "群馬県", "埼玉県", "千葉県", "東京都", "神奈川県",
  "新潟県", "富山県", "石川県", "福井県", "山梨県", "長野県", "岐阜県",
  "静岡県", "愛知県", "三重県", "滋賀県", "京都府", "大阪府", "兵庫県",
  "奈良県", "和歌山県", "鳥取県", "島根県", "岡山県", "広島県", "山口県",
  "徳島県", "香川県", "愛媛県", "高知県", "福岡県", "佐賀県", "長崎県",
  "熊本県", "大分県", "宮崎県", "鹿児島県", "沖縄県",
];

/** 20政令指定都市の親JISコード（行政区レコードから親レコードを自動合成する） */
export const DESIGNATED_CITIES = new Map([
  ["北海道:札幌市", "01100"],
  ["宮城県:仙台市", "04100"],
  ["埼玉県:さいたま市", "11100"],
  ["千葉県:千葉市", "12100"],
  ["神奈川県:横浜市", "14100"],
  ["神奈川県:川崎市", "14130"],
  ["神奈川県:相模原市", "14150"],
  ["新潟県:新潟市", "15100"],
  ["静岡県:静岡市", "22100"],
  ["静岡県:浜松市", "22130"],
  ["愛知県:名古屋市", "23100"],
  ["京都府:京都市", "26100"],
  ["大阪府:大阪市", "27100"],
  ["大阪府:堺市", "27140"],
  ["兵庫県:神戸市", "28100"],
  ["岡山県:岡山市", "33100"],
  ["広島県:広島市", "34100"],
  ["福岡県:北九州市", "40100"],
  ["福岡県:福岡市", "40130"],
  ["熊本県:熊本市", "43100"],
]);

const SUPPORTED_EXTS = new Set([".geojson", ".json", ".geojsonl", ".ndjson"]);

function roundCoord(val, digits = 5) {
  const factor = 10 ** digits;
  const rounded = Math.round(val * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * 任意の単一ポリゴン（外環＋穴）の緯度補正つき相対面積と外接矩形を算出する
 */
function measurePolygon(rings) {
  const outer = rings[0];
  if (!Array.isArray(outer) || outer.length < 3) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let area2 = 0;

  for (let i = 0; i < outer.length; i++) {
    const [x1, y1] = outer[i];
    const [x2, y2] = outer[(i + 1) % outer.length];
    if (x1 < minX) minX = x1;
    if (x1 > maxX) maxX = x1;
    if (y1 < minY) minY = y1;
    if (y1 > maxY) maxY = y1;
    area2 += x1 * y2 - x2 * y1;
  }

  if (!Number.isFinite(minX)) return null;
  const midLat = (minY + maxY) / 2;
  const areaScore = (Math.abs(area2) / 2) * Math.cos((midLat * Math.PI) / 180);

  return {
    areaScore,
    bounds: [minX, minY, maxX, maxY],
  };
}

/** 偶奇規則による点内包判定（外環と穴の全リングを同時評価） */
function isPointInPolygon(x, y, rings) {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y)) {
        const xHit = xi + ((y - yi) * (xj - xi)) / (yj - yi);
        if (x < xHit) inside = !inside;
      }
    }
  }
  return inside;
}

/**
 * ポリゴン内部に確実に収まる代表点（Shapely representative_point 相当）を算出する
 * 1) 外環の幾何重心が内部にあれば採用
 * 2) 凹型・ドーナツ型などで重心が出た場合は水平スキャンラインの最長内部区間の中点を採用
 */
export function computeRepresentativePoint(rings) {
  const outer = rings[0];
  if (!Array.isArray(outer) || outer.length < 3) {
    return { lat: 0, lng: 0 };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let area2 = 0;
  let cx = 0;
  let cy = 0;

  for (let i = 0; i < outer.length; i++) {
    const [x1, y1] = outer[i];
    const [x2, y2] = outer[(i + 1) % outer.length];
    if (x1 < minX) minX = x1;
    if (x1 > maxX) maxX = x1;
    if (y1 < minY) minY = y1;
    if (y1 > maxY) maxY = y1;
    const cross = x1 * y2 - x2 * y1;
    area2 += cross;
    cx += (x1 + x2) * cross;
    cy += (y1 + y2) * cross;
  }

  if (Math.abs(area2) > 1e-15) {
    const candLng = cx / (3 * area2);
    const candLat = cy / (3 * area2);
    if (isPointInPolygon(candLng, candLat, rings)) {
      return { lat: candLat, lng: candLng };
    }
  }

  // スキャンライン法: 最長の内部水平区間の中点を選ぶ
  const ratios = [0.5, 0.25, 0.75, 0.125, 0.875, 0.375, 0.625];
  let bestSpan = -1;
  let bestPoint = null;

  for (const r of ratios) {
    const y = minY + (maxY - minY) * r;
    const xs = [];
    for (const ring of rings) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i];
        const [xj, yj] = ring[j];
        if ((yi > y) !== (yj > y)) {
          xs.push(xi + ((y - yi) * (xj - xi)) / (yj - yi));
        }
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const span = xs[k + 1] - xs[k];
      if (span > bestSpan) {
        bestSpan = span;
        bestPoint = { lat: y, lng: (xs[k] + xs[k + 1]) / 2 };
      }
    }
    if (bestPoint && r === 0.5) break;
  }

  return bestPoint ?? { lat: (minY + maxY) / 2, lng: (minX + maxX) / 2 };
}

function* iterPolygonRings(geometry) {
  if (!geometry || typeof geometry !== "object") return;
  if (geometry.type === "Polygon" && Array.isArray(geometry.coordinates)) {
    yield geometry.coordinates;
  } else if (geometry.type === "MultiPolygon" && Array.isArray(geometry.coordinates)) {
    for (const poly of geometry.coordinates) {
      if (Array.isArray(poly)) yield poly;
    }
  } else if (geometry.type === "GeometryCollection" && Array.isArray(geometry.geometries)) {
    for (const sub of geometry.geometries) {
      yield* iterPolygonRings(sub);
    }
  }
}

/**
 * 巨大 GeoJSON FeatureCollection をメモリ一定で1地物ずつストリーム読み出しする
 */
export async function* streamGeoJsonFeatures(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".geojsonl" || ext === ".ndjson") {
    const rl = readline.createInterface({
      input: createReadStream(filePath, { encoding: "utf8" }),
      crlfDelay: Infinity,
    });
    for await (const line of rl) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      yield JSON.parse(trimmed);
    }
    return;
  }

  const stream = createReadStream(filePath, {
    encoding: "utf8",
    highWaterMark: 1024 * 1024,
  });

  let state = "FIND_FEATURES"; // "FIND_FEATURES" | "IN_FEATURES" | "DONE"
  let depth = 0;
  let inStr = false;
  let esc = false;
  let collectingKey = false;
  let keyBuf = "";
  let expectColon = false;
  let expectBracket = false;

  let featDepth = 0;
  let featParts = [];

  for await (const chunk of stream) {
    if (state === "DONE") break;
    let sliceStart = 0;

    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i];

      if (state === "FIND_FEATURES") {
        if (inStr) {
          if (esc) {
            if (collectingKey) keyBuf += ch;
            esc = false;
          } else if (ch === "\\") {
            esc = true;
          } else if (ch === '"') {
            inStr = false;
            if (collectingKey) {
              collectingKey = false;
              expectColon = keyBuf === "features";
            }
          } else if (collectingKey) {
            keyBuf += ch;
          }
          continue;
        }

        if (ch === '"') {
          inStr = true;
          expectColon = false;
          expectBracket = false;
          if (depth === 1) {
            collectingKey = true;
            keyBuf = "";
          }
          continue;
        }

        if (expectColon) {
          if (ch === ":") {
            expectColon = false;
            expectBracket = true;
          } else if (!/\s/.test(ch)) {
            expectColon = false;
          }
          continue;
        }

        if (expectBracket) {
          if (ch === "[") {
            expectBracket = false;
            state = "IN_FEATURES";
          } else if (!/\s/.test(ch)) {
            expectBracket = false;
          }
          continue;
        }

        if (ch === "{") depth++;
        else if (ch === "}") depth--;
        continue;
      }

      // state === "IN_FEATURES"
      if (featDepth === 0) {
        if (ch === "{") {
          featDepth = 1;
          inStr = false;
          esc = false;
          featParts = [];
          sliceStart = i;
        } else if (ch === "]") {
          state = "DONE";
          break;
        }
        continue;
      }

      if (inStr) {
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === '"') inStr = false;
      } else if (ch === '"') {
        inStr = true;
      } else if (ch === "{") {
        featDepth++;
      } else if (ch === "}") {
        featDepth--;
        if (featDepth === 0) {
          featParts.push(chunk.slice(sliceStart, i + 1));
          yield JSON.parse(featParts.join(""));
          featParts = [];
        }
      }
    }

    if (state === "IN_FEATURES" && featDepth > 0) {
      featParts.push(chunk.slice(sliceStart));
    }
  }
}

/**
 * N03 の新旧カラム仕様を吸収して自治体属性を抽出する
 * - 旧仕様 (〜2023): N03_003=郡・政令市名, N03_004=市区町村/行政区名
 * - 新仕様 (2024〜): N03_003=郡名, N03_004=市区町村/政令市名, N03_005=行政区名
 */
export function extractN03Attributes(props) {
  if (!props || typeof props !== "object") return null;

  const code = String(props.N03_007 ?? "").trim();
  const pref = String(props.N03_001 ?? "").trim();
  const c3 = String(props.N03_003 ?? "").trim();
  const c4 = String(props.N03_004 ?? "").trim();
  const c5 = String(props.N03_005 ?? "").trim();

  if (!/^\d{5}$/.test(code)) return null;

  let name = c4;
  let parentCity = "";
  let isWard = false;

  if (c5) {
    // 2024年以降の新N03仕様（政令指定都市の行政区）
    name = c5;
    parentCity = c4;
    isWard = DESIGNATED_CITIES.has(`${pref}:${parentCity}`);
  } else if (DESIGNATED_CITIES.has(`${pref}:${c3}`)) {
    // 2023年以前の旧N03仕様（政令指定都市の行政区）
    name = c4;
    parentCity = c3;
    isWard = true;
  }

  if (!name || name.includes("所属未定地")) return null;

  return {
    jis5: code,
    prefCode: Number(code.slice(0, 2)),
    pref,
    name,
    parentCity: isWard ? parentCity : "",
    kind: isWard ? 2 : 0,
  };
}

/**
 * Feature の非同期/同期イテラブルから municipalities.min.json ペイロードを組み立てる
 */
export async function buildDictionaryFromFeatures(
  features,
  { aliases = {}, source = "MLIT N03", generatedAt = new Date().toISOString().slice(0, 10) } = {}
) {
  const agg = new Map();

  for await (const feature of features) {
    const attrs = extractN03Attributes(feature?.properties);
    if (!attrs) continue;

    let entry = agg.get(attrs.jis5);
    if (!entry) {
      entry = {
        ...attrs,
        west: Infinity,
        south: Infinity,
        east: -Infinity,
        north: -Infinity,
        maxAreaScore: -1,
        bestRings: null,
      };
      agg.set(attrs.jis5, entry);
    }

    for (const rings of iterPolygonRings(feature.geometry)) {
      const m = measurePolygon(rings);
      if (!m) continue;
      const [minX, minY, maxX, maxY] = m.bounds;
      if (minX < entry.west) entry.west = minX;
      if (minY < entry.south) entry.south = minY;
      if (maxX > entry.east) entry.east = maxX;
      if (maxY > entry.north) entry.north = maxY;
      if (m.areaScore > entry.maxAreaScore) {
        entry.maxAreaScore = m.areaScore;
        entry.bestRings = rings;
      }
    }
  }

  const recordsByCode = new Map();
  const wardsByCity = new Map();

  for (const [code, entry] of [...agg.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (!Number.isFinite(entry.west)) continue;

    const pt = entry.bestRings
      ? computeRepresentativePoint(entry.bestRings)
      : { lat: (entry.south + entry.north) / 2, lng: (entry.west + entry.east) / 2 };

    entry.lat = pt.lat;
    entry.lng = pt.lng;

    recordsByCode.set(code, [
      code,
      entry.prefCode,
      entry.name,
      entry.parentCity,
      entry.kind,
      roundCoord(pt.lat),
      roundCoord(pt.lng),
      roundCoord(entry.west),
      roundCoord(entry.south),
      roundCoord(entry.east),
      roundCoord(entry.north),
    ]);

    if (entry.kind === 2) {
      const key = `${entry.pref}:${entry.parentCity}`;
      const list = wardsByCity.get(key) ?? [];
      list.push(entry);
      wardsByCity.set(key, list);
    }
  }

  // 20政令指定都市の親レコード（市全体）を自動合成
  for (const [cityKey, parentCode] of DESIGNATED_CITIES.entries()) {
    const wards = wardsByCity.get(cityKey);
    if (!wards || wards.length === 0) continue;
    const [, cityName] = cityKey.split(":");
    const avgLat = wards.reduce((s, w) => s + w.lat, 0) / wards.length;
    const avgLng = wards.reduce((s, w) => s + w.lng, 0) / wards.length;

    recordsByCode.set(parentCode, [
      parentCode,
      Number(parentCode.slice(0, 2)),
      cityName,
      "",
      1,
      roundCoord(avgLat),
      roundCoord(avgLng),
      roundCoord(Math.min(...wards.map((w) => w.west))),
      roundCoord(Math.min(...wards.map((w) => w.south))),
      roundCoord(Math.max(...wards.map((w) => w.east))),
      roundCoord(Math.max(...wards.map((w) => w.north))),
    ]);
  }

  const sortedRecords = [...recordsByCode.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, rec]) => rec);

  const nameToCodes = new Map();
  for (const rec of sortedRecords) {
    const list = nameToCodes.get(rec[2]) ?? [];
    list.push(rec[0]);
    nameToCodes.set(rec[2], list);
  }

  const duplicates = {};
  for (const [name, codes] of [...nameToCodes.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (codes.length > 1) duplicates[name] = codes;
  }

  return {
    version: 1,
    generatedAt,
    source,
    prefs: PREFS,
    records: sortedRecords,
    duplicates,
    aliases,
  };
}

async function collectInputFiles(inputPath) {
  const info = await stat(inputPath);
  if (info.isFile()) return [inputPath];

  const results = [];
  const walk = async (dir) => {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        await walk(full);
      } else if (ent.isFile() && SUPPORTED_EXTS.has(path.extname(ent.name).toLowerCase())) {
        results.push(full);
      }
    }
  };
  await walk(inputPath);
  results.sort();
  if (results.length === 0) {
    throw new Error(`No GeoJSON files found under: ${inputPath}`);
  }
  return results;
}

function parseCliArgs(argv) {
  const args = {
    input: "",
    output: "data/municipalities.min.json",
    aliases: "",
    source: "MLIT N03",
  };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    const val = argv[i + 1];
    if (key === "--input" && val) {
      args.input = val;
      i++;
    } else if (key === "--output" && val) {
      args.output = val;
      i++;
    } else if (key === "--aliases" && val) {
      args.aliases = val;
      i++;
    } else if (key === "--source" && val) {
      args.source = val;
      i++;
    }
  }
  if (!args.input) {
    throw new Error(
      'Usage: node scripts/build-municipality-dict.mjs --input <file-or-dir> [--output data/municipalities.min.json] [--aliases scripts/aliases.json] [--source "MLIT N03"]'
    );
  }
  return args;
}

async function main() {
  const cli = parseCliArgs(process.argv.slice(2));
  const files = await collectInputFiles(cli.input);

  let aliases = {};
  if (cli.aliases) {
    aliases = JSON.parse(await readFile(cli.aliases, "utf8"));
  }

  async function* allFeatures() {
    for (const file of files) {
      console.error(`Reading ${file} ...`);
      yield* streamGeoJsonFeatures(file);
    }
  }

  const payload = await buildDictionaryFromFeatures(allFeatures(), {
    aliases,
    source: cli.source,
  });

  await mkdir(path.dirname(cli.output), { recursive: true });
  const json = JSON.stringify(payload);
  await writeFile(cli.output, json, "utf8");

  const kb = (Buffer.byteLength(json, "utf8") / 1024).toFixed(1);
  console.error(
    `Wrote ${cli.output} (${kb} KB, records=${payload.records.length}, duplicate_names=${Object.keys(payload.duplicates).length})`
  );
}

const isMain =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
