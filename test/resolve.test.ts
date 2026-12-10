import { describe, expect, it } from "vitest";
import {
  MunicipalityResolver,
  normalizeAreaText,
  type MunicipalityDictData,
} from "../src/spatial/resolve.js";

const FIXTURE_DICT: MunicipalityDictData = {
  version: "1.0-test",
  source: "unit-test-fixture",
  prefs: {
    "01": "北海道",
    "12": "千葉県",
    "13": "東京都",
    "14": "神奈川県",
    "23": "愛知県",
    "27": "大阪府",
    "34": "広島県",
  },
  items: [
    // Duplicate name: 北区 (3 entries)
    ["01102", 1, "北区", "札幌市", 2, 43.0908, 141.3408, 141.29, 43.06, 141.43, 43.18],
    ["13117", 13, "北区", null, 0, 35.7528, 139.7336, 139.70, 35.73, 139.76, 35.79],
    ["23103", 23, "北区", "名古屋市", 2, 35.2036, 136.9125, 136.89, 35.18, 136.95, 35.23],
    // Duplicate name: 府中市 (2 entries)
    ["13206", 13, "府中市", null, 0, 35.669, 139.4777, 139.43, 35.64, 139.53, 35.70],
    ["34208", 34, "府中市", null, 0, 34.569, 133.2367, 133.09, 34.53, 133.30, 34.72],
    // Designated city + wards: 横浜市
    ["14100", 14, "横浜市", null, 1, 35.4437, 139.638, 139.46, 35.31, 139.79, 35.59],
    ["14101", 14, "鶴見区", "横浜市", 2, 35.5084, 139.6826, 139.64, 35.47, 139.73, 35.54],
    ["14103", 14, "西区", "横浜市", 2, 35.4536, 139.6168, 139.60, 35.44, 139.64, 35.47],
    // Variant kanji/kana targets
    ["12224", 12, "鎌ケ谷市", null, 0, 35.7764, 140.0005, 139.97, 35.74, 140.03, 35.80],
    ["13307", 13, "檜原村", null, 0, 35.7278, 139.1494, 139.01, 35.67, 139.21, 35.78],
    // County-stripped & partial match targets
    ["23206", 23, "春日井市", null, 0, 35.2475, 136.9722, 136.91, 35.21, 137.07, 35.32],
    ["23342", 23, "豊山町", null, 0, 35.2528, 136.9169, 136.90, 35.24, 136.93, 35.27],
    // Alias target
    ["13101", 13, "千代田区", null, 0, 35.694, 139.7536, 139.73, 35.67, 139.78, 35.71],
  ],
  duplicates: {
    北区: ["01102", "13117", "23103"],
    府中市: ["13206", "34208"],
  },
  aliases: {
    丸の内: "13101",
    みなとみらい: "14103",
  },
};

describe("spatial/resolve", () => {
  const resolver = new MunicipalityResolver({ data: FIXTURE_DICT });

  it("normalizes variants, NFKC, and separators in normalizeAreaText", () => {
    expect(normalizeAreaText("鎌ヶ谷市")).toBe("鎌ケ谷市");
    expect(normalizeAreaText("鎌ヵ谷市")).toBe("鎌ケ谷市");
    expect(normalizeAreaText("鎌ガ谷市")).toBe("鎌ケ谷市");
    expect(normalizeAreaText("桧原村")).toBe("檜原村");
    expect(normalizeAreaText("澤櫻濱廣邊邉龍")).toBe("沢桜浜広辺辺竜");
    expect(normalizeAreaText("東京都　北・区")).toBe("東京都北区");
  });

  it("resolves 5-digit, 6-digit, and full-width JIS codes", () => {
    const r5 = resolver.resolve("13117");
    expect(r5.status).toBe("resolved");
    if (r5.status === "resolved") {
      expect(r5.matchedBy).toBe("jis_code");
      expect(r5.municipality.fullName).toBe("東京都北区");
    }

    const r6 = resolver.resolve("131172");
    expect(r6.status).toBe("resolved");
    if (r6.status === "resolved") {
      expect(r6.municipality.jis5).toBe("13117");
    }

    expect(resolver.resolve("131170").status).toBe("not_found");
    expect(resolver.resolve("---").status).toBe("not_found");
    expect(resolver.resolve("大阪府西春日井郡豊山町").status).toBe("not_found");

    const rFullWidth = resolver.resolve("１３１１７");
    expect(rFullWidth.status).toBe("resolved");
    if (rFullWidth.status === "resolved") {
      expect(rFullWidth.municipality.jis5).toBe("13117");
    }
  });

  it("returns ambiguous with totalCandidates and respects limit for duplicate names", () => {
    const kita = resolver.resolve("北区", { limit: 2 });
    expect(kita.status).toBe("ambiguous");
    if (kita.status === "ambiguous") {
      expect(kita.totalCandidates).toBe(3);
      expect(kita.candidates).toHaveLength(2);
      expect(kita.hint.length).toBeGreaterThan(0);
    }

    const fuchu = resolver.resolve("府中市");
    expect(fuchu.status).toBe("ambiguous");
    if (fuchu.status === "ambiguous") {
      expect(fuchu.totalCandidates).toBe(2);
      expect(fuchu.candidates.map((c) => c.jis5)).toEqual(["13206", "34208"]);
    }

    // Disambiguated with prefecture
    const tokyoKita = resolver.resolve("東京都北区");
    expect(tokyoKita.status).toBe("resolved");
    if (tokyoKita.status === "resolved") {
      expect(tokyoKita.municipality.jis5).toBe("13117");
    }
  });

  it("resolves designated cities with attached wards and ward shorthands", () => {
    const yokohama = resolver.resolve("横浜市");
    expect(yokohama.status).toBe("resolved");
    if (yokohama.status === "resolved") {
      expect(yokohama.municipality.kind).toBe("designated_city");
      expect(yokohama.municipality.wards).toHaveLength(2);
      expect(yokohama.municipality.wards?.map((w) => w.jis5)).toEqual(["14101", "14103"]);
    }

    for (const q of ["神奈川県横浜市西区", "横浜市西区", "横浜西区"]) {
      const ward = resolver.resolve(q);
      expect(ward.status).toBe("resolved");
      if (ward.status === "resolved") {
        expect(ward.municipality.jis5).toBe("14103");
        expect(ward.municipality.kind).toBe("ward");
      }
    }
  });

  it("resolves spelling variants (鎌ヶ谷市 / 桧原村)", () => {
    const kamagaya = resolver.resolve("鎌ヶ谷市");
    expect(kamagaya.status).toBe("resolved");
    if (kamagaya.status === "resolved") {
      expect(kamagaya.municipality.jis5).toBe("12224");
    }

    const hinohara = resolver.resolve("桧原村");
    expect(hinohara.status).toBe("resolved");
    if (hinohara.status === "resolved") {
      expect(hinohara.municipality.jis5).toBe("13307");
    }
  });

  it("strips county names (愛知県西春日井郡豊山町 -> 愛知県豊山町)", () => {
    const toyoyama = resolver.resolve("愛知県西春日井郡豊山町");
    expect(toyoyama.status).toBe("resolved");
    if (toyoyama.status === "resolved") {
      expect(toyoyama.matchedBy).toBe("county_stripped");
      expect(toyoyama.municipality.jis5).toBe("23342");
    }
  });

  it("resolves aliases, suffix-omitted names, and prefecture-prefixed partial matches", () => {
    const alias = resolver.resolve("丸の内");
    expect(alias.status).toBe("resolved");
    if (alias.status === "resolved") {
      expect(alias.matchedBy).toBe("alias");
      expect(alias.municipality.jis5).toBe("13101");
    }

    const suffixOmitted = resolver.resolve("春日井");
    expect(suffixOmitted.status).toBe("resolved");
    if (suffixOmitted.status === "resolved") {
      expect(suffixOmitted.matchedBy).toBe("suffix_omitted");
      expect(suffixOmitted.municipality.jis5).toBe("23206");
    }

    const partial = resolver.resolve("愛知県春日");
    expect(partial.status).toBe("resolved");
    if (partial.status === "resolved") {
      expect(partial.matchedBy).toBe("partial");
      expect(partial.municipality.jis5).toBe("23206");
    }
  });

  it("returns not_found for unknown queries", () => {
    const res = resolver.resolve("存在しない市町村XYZ");
    expect(res.status).toBe("not_found");
  });
});
