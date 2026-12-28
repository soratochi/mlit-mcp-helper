interface GeoJsonFeature {
  type?: string;
  geometry?: unknown;
  properties?: Record<string, unknown> | null;
}

/**
 * Commercial-use restrictions for the Reinfolib API.
 *
 * The 国土数値情報 layers below are marked 「一部非商用」 on
 * https://www.reinfolib.mlit.go.jp/help/contents/ : data for the listed prefectures /
 * municipalities may not be used commercially. This service is treated as commercial use,
 * so features from those areas are withheld. Entries marked ※ on that page
 * (「一部条件付きで商用利用可」) are withheld as well, because the conditions are per dataset.
 *
 * The table is copied from mlit-mcp-worker (src/mlit/commercial.ts), which keeps a snapshot of the
 * official lists and a weekly check for changes. Update both repositories together.
 *
 * Matching is fail-closed: a feature from a restricted layer whose prefecture / municipality
 * cannot be identified is withheld too.
 */

interface Restriction {
  /** Short dataset label, shown in usage_restrictions. */
  dataset: string;
  /** Property keys holding a 2-digit prefecture or 5-digit municipality code, tried in order. */
  codeKeys: string[];
  /** Restricted prefectures (2-digit codes): the whole prefecture. */
  prefectures?: string[];
  /** Prefectures restricted except for these municipalities (5-digit code prefixes). */
  prefecturesExcept?: Record<string, string[]>;
  /** Restricted municipalities (5-digit code prefixes, so "011" covers 札幌市 and its wards). */
  municipalities?: string[];
}

// Source: 「非商用となっている自治体」 lists on https://www.reinfolib.mlit.go.jp/help/contents/
// (checked 2026-12). Municipality codes were checked against the bundled municipality list.
const SCHOOL_DISTRICT_MUNICIPALITIES = [
  "04209", // 宮城県 多賀城市
  "05207", // 秋田県 湯沢市
  "07505", // 福島県 古殿町
  "08225", // 茨城県 常陸大宮市
  "11202", "11208", "11214", "11221", // 埼玉県 熊谷市・所沢市・春日部市・草加市
  "12210", // 千葉県 茂原市
  "13402", // 東京都 青ヶ島村
  "14384", // 神奈川県 湯河原町
  "18202", "18207", // 福井県 敦賀市・鯖江市
  "19201", // 山梨県 甲府市
  "22212", // 静岡県 焼津市
  "23203", "23207", // 愛知県 一宮市・豊川市
  "26204", // 京都府 宇治市
  "27202", // 大阪府 岸和田市
  "28207", "28216", // 兵庫県 伊丹市・高砂市
  "30362", // 和歌山県 広川町
  "40228", // 福岡県 朝倉市
  "43404", // 熊本県 菊陽町
  "45201", // 宮崎県 宮崎市
];

const SAPPORO = "011"; // 01100 and wards 01101-01110
const OSAKA_CITY = "271"; // 27100 and wards 27102-27128
const SAGAMIHARA = "1415"; // 14150 and wards 14151-14153

export const COMMERCIAL_RESTRICTIONS: Record<number, Restriction> = {
  7: { dataset: "小学校区", codeKeys: ["A27_001"], municipalities: SCHOOL_DISTRICT_MUNICIPALITIES },
  8: { dataset: "中学校区", codeKeys: ["A32_001"], municipalities: SCHOOL_DISTRICT_MUNICIPALITIES },
  10: {
    dataset: "保育園・幼稚園等",
    codeKeys: ["administrativeAreaCode", "P14_003"],
    municipalities: [SAPPORO, "10202", "28203", "47201"], // 札幌市, 高崎市, 明石市, 那覇市
    prefectures: ["30", "32", "33", "42"], // 和歌山県, 島根県, 岡山県, 長崎県
    prefecturesExcept: { "14": [SAGAMIHARA], "40": ["40203"] }, // 神奈川県 (相模原市以外), 福岡県 (久留米市以外)
  },
  12: {
    dataset: "福祉施設",
    codeKeys: ["P14_003", "administrativeAreaCode"],
    municipalities: [SAPPORO, "10202", "23202", "47201"], // 札幌市, 高崎市, 岡崎市, 那覇市
    prefectures: ["03", "14", "21", "30", "32", "33", "38", "42"], // 岩手, 神奈川, 岐阜, 和歌山, 島根, 岡山, 愛媛, 長崎
    prefecturesExcept: {
      "27": [OSAKA_CITY, "27212"], // 大阪府 (大阪市・八尾市以外)
      "28": ["28202", "28204"], // 兵庫県 (尼崎市・西宮市以外)
      "40": ["40203"], // 福岡県 (久留米市以外)
    },
  },
  16: {
    dataset: "災害危険区域",
    codeKeys: ["A48_003"],
    municipalities: ["01202", "02445", "03202", "07543", "26202", "45203"], // 函館市, 南部町, 宮古市, 富岡町, 舞鶴市, 延岡市
    prefecturesExcept: { "20": ["20211"] }, // 長野県 (中野市以外)
  },
  19: { dataset: "自然公園地域", codeKeys: ["PREFEC_CD"], prefectures: ["33"] }, // 岡山県
  21: {
    dataset: "地すべり防止地区",
    codeKeys: [],
    prefectures: ["03", "04", "07", "21", "24", "33", "40", "42", "44"], // 岩手, 宮城, 福島, 岐阜, 三重, 岡山, 福岡, 長崎, 大分
  },
  22: { dataset: "急傾斜地崩壊危険区域", codeKeys: [], prefectures: ["21", "33", "42"] }, // 岐阜, 岡山, 長崎
  28: {
    dataset: "津波浸水想定",
    codeKeys: ["A40_002"],
    prefectures: ["04", "12", "24", "26", "32", "42", "44"], // 宮城, 千葉, 三重, 京都, 島根, 長崎, 大分
  },
  29: {
    dataset: "土砂災害警戒区域",
    codeKeys: ["A33_003"],
    prefectures: ["14", "26", "30", "31", "34", "42"], // 神奈川, 京都, 和歌山, 鳥取, 広島, 長崎
  },
};

const PREFECTURE_NAMES = [
  "北海道", "青森県", "岩手県", "宮城県", "秋田県", "山形県", "福島県", "茨城県", "栃木県", "群馬県",
  "埼玉県", "千葉県", "東京都", "神奈川県", "新潟県", "富山県", "石川県", "福井県", "山梨県", "長野県",
  "岐阜県", "静岡県", "愛知県", "三重県", "滋賀県", "京都府", "大阪府", "兵庫県", "奈良県", "和歌山県",
  "鳥取県", "島根県", "岡山県", "広島県", "山口県", "徳島県", "香川県", "愛媛県", "高知県", "福岡県",
  "佐賀県", "長崎県", "熊本県", "大分県", "宮崎県", "鹿児島県", "沖縄県",
];

interface FeatureArea {
  prefecture: string;
  municipality?: string;
}

function codeString(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    value = String(value).padStart(value < 100 ? 2 : 5, "0");
  }
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return /^\d{2}$/.test(trimmed) || /^\d{5}$/.test(trimmed) ? trimmed : undefined;
}

function featureArea(restriction: Restriction, properties: Record<string, unknown>): FeatureArea | undefined {
  for (const key of restriction.codeKeys) {
    const code = codeString(properties[key]);
    if (code) return { prefecture: code.slice(0, 2), municipality: code.length === 5 ? code : undefined };
  }
  // Fallback: a property whose value is exactly a prefecture name (e.g. A40_001 "宮城県").
  for (const value of Object.values(properties)) {
    if (typeof value !== "string") continue;
    const index = PREFECTURE_NAMES.indexOf(value.trim());
    if (index >= 0) return { prefecture: String(index + 1).padStart(2, "0") };
  }
  return undefined;
}

function isRestricted(restriction: Restriction, area: FeatureArea | undefined): boolean {
  if (!area) return true; // fail closed
  const { prefecture, municipality } = area;
  if (restriction.prefectures?.includes(prefecture)) return true;
  const exceptions = restriction.prefecturesExcept?.[prefecture];
  if (exceptions) {
    // Without a municipality code we cannot tell whether the feature is in an exempt city.
    return !municipality || !exceptions.some((prefix) => municipality.startsWith(prefix));
  }
  if (restriction.municipalities?.length) {
    if (!municipality) {
      // Only a prefecture is known: withhold if any restricted municipality is in it.
      return restriction.municipalities.some((prefix) => prefix.startsWith(prefecture));
    }
    return restriction.municipalities.some((prefix) => municipality.startsWith(prefix));
  }
  return false;
}

export function isCommerciallyRestrictedApi(apiId: number): boolean {
  return Object.hasOwn(COMMERCIAL_RESTRICTIONS, apiId);
}

/** Split a layer's features into those usable commercially and the number withheld. */
export function applyCommercialRestrictions(
  apiId: number,
  features: GeoJsonFeature[]
): { features: GeoJsonFeature[]; withheld: number } {
  const restriction = COMMERCIAL_RESTRICTIONS[apiId];
  if (!restriction) return { features, withheld: 0 };
  const kept = features.filter((feature) => !isRestricted(restriction, featureArea(restriction, feature.properties ?? {})));
  return { features: kept, withheld: features.length - kept.length };
}

// The Python upstream labels each layer with file_name `${API_CONFIG.name}.geojson`, not an API id.
const UPSTREAM_LAYER_NAMES: Record<number, string> = {
  7: "国土数値情報（小学校区）",
  8: "国土数値情報（中学校区）",
  10: "国土数値情報（保育園・幼稚園等）",
  12: "国土数値情報（福祉施設）",
  16: "国土数値情報（災害危険区域）",
  19: "国土数値情報（自然公園地域）",
  21: "国土数値情報（地すべり防止地区）",
  22: "国土数値情報（急傾斜地崩壊危険区域）",
  28: "国土数値情報（津波浸水想定）",
  29: "国土数値情報（土砂災害警戒区域）",
};

export function restrictedApiForFileName(fileName: unknown): number | undefined {
  if (typeof fileName !== "string") return undefined;
  const base = fileName.trim().replace(/\.geojson$/i, "");
  for (const [apiId, name] of Object.entries(UPSTREAM_LAYER_NAMES)) {
    if (base === name || base.includes(name.replace(/^国土数値情報（|）$/g, ""))) return Number(apiId);
  }
  return undefined;
}

/** True when unparseable text references a restricted layer's `.geojson` filename. */
export function containsRestrictedLayerText(text: string): boolean {
  return [...text.matchAll(/([^"\s]+)\.geojson/gi)].some(
    (m) => restrictedApiForFileName(m[1]) !== undefined
  );
}

export interface UsageRestrictions {
  note: string;
  layers: Array<{ apiId: number; dataset: string; withheld: number }>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Withhold non-commercial features from an upstream get_multi_api payload
 * (`{ status, data: { api_results: [{ file_name, data: FeatureCollection }] } }`).
 * Returns a new payload; layers that lost features carry `restricted: { withheld }` and the
 * payload's data gets `usage_restrictions`. Other payloads are returned unchanged.
 */
export function restrictUpstreamPayload(payload: unknown): { payload: unknown; restrictions?: UsageRestrictions } {
  const container = isRecord(payload) && isRecord(payload.data) && Array.isArray(payload.data.api_results)
    ? payload.data
    : isRecord(payload) && Array.isArray(payload.api_results) ? payload : undefined;
  if (!container) return { payload };

  const layers: UsageRestrictions["layers"] = [];
  const apiResults = (container.api_results as unknown[]).map((item) => {
    if (!isRecord(item)) return item;
    const apiId = restrictedApiForFileName(item.file_name);
    if (apiId === undefined) return item;
    const data = item.data;
    const features = isRecord(data) && Array.isArray(data.features) ? (data.features as GeoJsonFeature[]) : undefined;
    if (!features) {
      // Unknown shape for a restricted layer: drop the data rather than pass it through.
      if (data === undefined || data === null) return item;
      layers.push({ apiId, dataset: COMMERCIAL_RESTRICTIONS[apiId].dataset, withheld: 1 });
      return { ...item, data: null, restricted: { withheld: 1 } };
    }
    const usable = applyCommercialRestrictions(apiId, features);
    if (usable.withheld === 0) return item;
    layers.push({ apiId, dataset: COMMERCIAL_RESTRICTIONS[apiId].dataset, withheld: usable.withheld });
    return { ...item, data: { ...(data as Record<string, unknown>), features: usable.features }, restricted: { withheld: usable.withheld } };
  });
  if (layers.length === 0) return { payload };

  const restrictions = { note: COMMERCIAL_RESTRICTION_NOTE, layers };
  const nextContainer = { ...container, api_results: apiResults, usage_restrictions: restrictions };
  const next = container === payload ? nextContainer : { ...(payload as Record<string, unknown>), data: nextContainer };
  return { payload: next, restrictions };
}

export const COMMERCIAL_RESTRICTION_NOTE =
  "一部の自治体のデータは商用利用が認められていないため（不動産情報ライブラリ「コンテンツの出典」の非商用一覧）、" +
  "本ツールでは該当する地物を返していません。restricted が付いたレイヤーは「該当なし」を意味しません。";
