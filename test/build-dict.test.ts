import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildDictionaryFromFeatures,
  computeRepresentativePoint,
  extractN03Attributes,
  streamGeoJsonFeatures,
} from "../scripts/build-municipality-dict.mjs";
import {
  MunicipalityResolver,
  type MunicipalityDictData,
} from "../src/spatial/resolve.js";

function rectRing(west: number, south: number, east: number, north: number) {
  return [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
    [west, south],
  ];
}

describe("scripts/build-municipality-dict.mjs", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mlit-build-dict-test-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("extracts both pre-2024 and 2024+ N03 attributes and skips invalid/undecided areas", () => {
    // 2024+ schema: N03_004=横浜市, N03_005=西区
    expect(
      extractN03Attributes({
        N03_001: "神奈川県",
        N03_004: "横浜市",
        N03_005: "西区",
        N03_007: "14103",
      })
    ).toEqual({
      jis5: "14103",
      prefCode: 14,
      pref: "神奈川県",
      name: "西区",
      parentCity: "横浜市",
      kind: 2,
    });

    // Pre-2024 schema: N03_003=札幌市, N03_004=北区
    expect(
      extractN03Attributes({
        N03_001: "北海道",
        N03_003: "札幌市",
        N03_004: "北区",
        N03_007: "01102",
      })
    ).toEqual({
      jis5: "01102",
      prefCode: 1,
      pref: "北海道",
      name: "北区",
      parentCity: "札幌市",
      kind: 2,
    });

    // Undecided area / missing code excluded
    expect(
      extractN03Attributes({
        N03_001: "東京都",
        N03_004: "所属未定地",
        N03_007: "13999",
      })
    ).toBeNull();
    expect(
      extractN03Attributes({
        N03_001: "東京都",
        N03_004: "北区",
        N03_007: "",
      })
    ).toBeNull();
  });

  it("computes an interior representative point even for a donut polygon with a hole at its center", () => {
    // Outer square [139.0..140.0] x [35.0..36.0], inner hole [139.2..139.8] x [35.2..35.8]
    // Geometric centroid (139.5, 35.5) falls inside the hole -> must fall back to scanline interior
    const donut = [
      rectRing(139.0, 35.0, 140.0, 36.0),
      rectRing(139.2, 35.2, 139.8, 35.8),
    ];
    const pt = computeRepresentativePoint(donut);
    const inHole = pt.lng > 139.2 && pt.lng < 139.8 && pt.lat > 35.2 && pt.lat < 35.8;
    expect(inHole).toBe(false);
    expect(pt.lng).toBeGreaterThan(139.0);
    expect(pt.lng).toBeLessThan(140.0);
    expect(pt.lat).toBeGreaterThan(35.0);
    expect(pt.lat).toBeLessThan(36.0);
  });

  it("streams GeoJSON FeatureCollection & GeoJSONL, synthesizes designated cities, and loads into MunicipalityResolver", async () => {
    const features = [
      {
        type: "Feature",
        properties: { N03_001: "東京都", N03_004: "北区", N03_007: "13117" },
        geometry: {
          type: "Polygon",
          coordinates: [rectRing(139.70, 35.73, 139.76, 35.79)],
        },
      },
      {
        type: "Feature",
        properties: { N03_001: "北海道", N03_003: "札幌市", N03_004: "北区", N03_007: "01102" },
        geometry: {
          type: "Polygon",
          coordinates: [rectRing(141.29, 43.06, 141.43, 43.18)],
        },
      },
      {
        type: "Feature",
        properties: { N03_001: "神奈川県", N03_004: "横浜市", N03_005: "鶴見区", N03_007: "14101" },
        geometry: {
          type: "Polygon",
          coordinates: [rectRing(139.64, 35.47, 139.73, 35.54)],
        },
      },
      {
        type: "Feature",
        properties: { N03_001: "神奈川県", N03_004: "横浜市", N03_005: "西区", N03_007: "14103" },
        geometry: {
          type: "Polygon",
          coordinates: [rectRing(139.60, 35.44, 139.64, 35.47)],
        },
      },
    ];

    const geojsonPath = path.join(tmpDir, "sample.geojson");
    fs.writeFileSync(
      geojsonPath,
      JSON.stringify({ type: "FeatureCollection", features }),
      "utf8"
    );

    const dict = (await buildDictionaryFromFeatures(streamGeoJsonFeatures(geojsonPath), {
      aliases: { みなとみらい: "14103" },
      source: "MLIT N03 test",
    })) as MunicipalityDictData;

    expect(dict.records).toHaveLength(6); // 4 base + synthesized 札幌市(01100) + 横浜市(14100)
    expect(dict.duplicates?.["北区"]).toEqual(["01102", "13117"]);

    // Verify end-to-end compatibility with MunicipalityResolver
    const resolver = new MunicipalityResolver({ data: dict });

    const yokohama = resolver.resolve("横浜市");
    expect(yokohama.status).toBe("resolved");
    if (yokohama.status === "resolved") {
      expect(yokohama.municipality.jis5).toBe("14100");
      expect(yokohama.municipality.kind).toBe("designated_city");
      expect(yokohama.municipality.wards?.map((w) => w.jis5)).toEqual(["14101", "14103"]);
    }

    const kita = resolver.resolve("北区");
    expect(kita.status).toBe("ambiguous");
    if (kita.status === "ambiguous") {
      expect(kita.totalCandidates).toBe(2);
    }

    const tokyoKita = resolver.resolve("13117");
    expect(tokyoKita.status).toBe("resolved");
    if (tokyoKita.status === "resolved") {
      expect(tokyoKita.municipality.fullName).toBe("東京都北区");
    }

    // Also test GeoJSONL streaming
    const geojsonlPath = path.join(tmpDir, "sample.geojsonl");
    fs.writeFileSync(
      geojsonlPath,
      features.map((f) => JSON.stringify(f)).join("\n"),
      "utf8"
    );
    const streamed: unknown[] = [];
    for await (const feat of streamGeoJsonFeatures(geojsonlPath)) {
      streamed.push(feat);
    }
    expect(streamed).toHaveLength(4);
  });
});
