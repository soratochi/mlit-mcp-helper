// Pure helpers for area-report.mjs, kept separate so tests can import them without running the report.

// 地価公示 (as of Jan 1) is published in March, so from April (JST) the current year has data.
// The upstream server defaults to "last year", which lags by a year after April.
export function defaultTargetYear(now = new Date()) {
  const jst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  return jst.getUTCMonth() >= 3 ? jst.getUTCFullYear() : jst.getUTCFullYear() - 1;
}

// Station records carry one "<year>_passenger_count" column per survey year; use the newest
// year with a positive count so new releases are picked up without code changes.
export function latestPassengerCount(props) {
  let best = { year: null, count: null };
  for (const [key, value] of Object.entries(props ?? {})) {
    const match = /^(\d{4})_passenger_count$/.exec(key);
    const count = Number(value);
    if (!match || !Number.isFinite(count) || count <= 0) continue;
    const year = Number(match[1]);
    if (best.year === null || year > best.year) best = { year, count };
  }
  return best;
}

// 不動産情報ライブラリ API利用規約 第7条: this credit must be shown verbatim where readers can see it.
export const REINFOLIB_CREDIT =
  "このサービスは、国土交通省の不動産情報ライブラリのAPI機能を使用していますが、提供情報の最新性、正確性、完全性等が保証されたものではありません";

// Processed results must not look like MLIT's own material.
export const REPORT_ATTRIBUTION =
  "出典：国土交通省 不動産情報ライブラリ（https://www.reinfolib.mlit.go.jp/）。本レポートは API の提供情報を取得・加工・集計して作成したもので、国土交通省が作成したものではありません。";

// Landslide zones (API 29) are withheld for prefectures whose data may not be used commercially;
// a withheld layer must not read as "none found".
export function landslideLabel(count, restricted, noneText = "なし") {
  if (restricted) return count > 0 ? `${count}件（一部は商用利用不可のため対象外）` : "対象外（商用利用不可の地域）";
  return count > 0 ? `${count}件` : noneText;
}

// Accept only absolute http(s) URLs so untrusted upstream strings cannot emit javascript:/data: links.
export function safeHttpUrl(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : null;
  } catch {
    return null;
  }
}
