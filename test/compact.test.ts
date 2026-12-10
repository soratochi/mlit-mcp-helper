import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { compactMlitResponse } from "../src/proxy/compact.js";

function makeLargePolygon(vertexCount: number, baseLng = 139.7, baseLat = 35.6) {
  const ring: Array<[number, number]> = [];
  for (let i = 0; i < vertexCount; i += 1) {
    const angle = (2 * Math.PI * i) / vertexCount;
    ring.push([
      baseLng + 0.01 * Math.cos(angle),
      baseLat + 0.01 * Math.sin(angle),
    ]);
  }
  ring.push(ring[0]);
  return {
    type: "Polygon",
    coordinates: [ring],
  };
}

describe("proxy/compact", () => {
  it("compacts a huge Polygon into a centroid while preserving 0 and false and stripping empty values", () => {
    const raw = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: {
            name: "テスト区域",
            count: 0,
            active: false,
            emptyStr: "",
            nullVal: null,
            undefVal: undefined,
          },
          geometry: makeLargePolygon(500),
        },
      ],
    };

    const result = compactMlitResponse(raw, { geometryMode: "centroid" });
    expect(result.spilled).toBe(false);
    if (result.spilled) return;

    expect(result.bytes).toBeLessThan(result.rawBytes / 10);
    const data = result.data as {
      _totalFeatures: number;
      _returnedFeatures: number;
      features: Array<{
        properties: Record<string, unknown>;
        geometry: { type: string; centroid: { lat: number; lng: number } };
      }>;
    };
    expect(data._totalFeatures).toBe(1);
    expect(data._returnedFeatures).toBe(1);

    const props = data.features[0].properties;
    expect(props.count).toBe(0);
    expect(props.active).toBe(false);
    expect("emptyStr" in props).toBe(false);
    expect("nullVal" in props).toBe(false);
    expect("undefVal" in props).toBe(false);

    expect(data.features[0].geometry.type).toBe("Polygon");
    expect(data.features[0].geometry.centroid.lat).toBeCloseTo(35.6, 3);
    expect(data.features[0].geometry.centroid.lng).toBeCloseTo(139.7, 3);
  });

  it("supports bbox and none geometry modes", () => {
    const feature = {
      type: "Feature",
      properties: { id: 1 },
      geometry: makeLargePolygon(40, 139.75, 35.68),
    };

    const bboxRes = compactMlitResponse(feature, { geometryMode: "bbox" });
    expect(bboxRes.spilled).toBe(false);
    if (!bboxRes.spilled) {
      const f = bboxRes.data as { geometry: { type: string; bbox: number[] } };
      expect(f.geometry.type).toBe("Polygon");
      expect(f.geometry.bbox).toHaveLength(4);
    }

    const noneRes = compactMlitResponse(feature, { geometryMode: "none" });
    expect(noneRes.spilled).toBe(false);
    if (!noneRes.spilled) {
      const f = noneRes.data as Record<string, unknown>;
      expect("geometry" in f).toBe(false);
    }
  });

  it("automatically falls back from rounded to centroid when rounded exceeds maxBytes", () => {
    const raw = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: { name: "巨大ポリゴン" },
          geometry: makeLargePolygon(400),
        },
      ],
    };

    const result = compactMlitResponse(raw, {
      geometryMode: "rounded",
      maxBytes: 1500,
    });

    expect(result.spilled).toBe(false);
    expect(result.fallbackApplied).toBe(true);
    expect(result.geometryMode).toBe("centroid");
  });

  it("spills raw JSON to disk via injected writer when compacted payload still exceeds maxBytes", () => {
    const written: Array<{ filePath: string; content: string }> = [];
    const writeSpillFile = vi.fn((filePath: string, content: string) => {
      written.push({ filePath, content });
    });

    const raw = {
      type: "FeatureCollection",
      features: Array.from({ length: 15 }, (_, idx) => ({
        type: "Feature",
        properties: {
          id: idx,
          title: `Feature-${idx}`,
          description: "X".repeat(300),
        },
        geometry: {
          type: "Point",
          coordinates: [139.7 + idx * 0.001, 35.6 + idx * 0.001],
        },
      })),
    };

    const result = compactMlitResponse(raw, {
      geometryMode: "centroid",
      maxItems: 20,
      maxBytes: 500,
      spillDir: "/virtual/spill",
      writeSpillFile,
    });

    expect(result.spilled).toBe(true);
    if (!result.spilled) return;

    expect(writeSpillFile).toHaveBeenCalledTimes(1);
    expect(path.basename(result.savedPath)).toMatch(/^mlit-spill-[0-9a-f]{16}\.json$/);
    expect(result.rawBytes).toBe(Buffer.byteLength(JSON.stringify(raw), "utf8"));
    expect(written[0].content).toBe(JSON.stringify(raw));

    expect(result.summary.totalItems).toBe(15);
    expect(result.summary.geometryTypes).toEqual(["Point"]);
    expect(result.summary.propertyKeys).toEqual(["description", "id", "title"]);
    expect(result.summary.sampleItems).toHaveLength(3);
    expect(result.hint).toContain(result.savedPath);
  });

  it("trims FeatureCollection features and generic arrays to maxItems", () => {
    const fc = {
      type: "FeatureCollection",
      features: Array.from({ length: 30 }, (_, i) => ({
        type: "Feature",
        properties: { idx: i },
        geometry: { type: "Point", coordinates: [139.7, 35.6] },
      })),
    };

    const fcResult = compactMlitResponse(fc, { maxItems: 5 });
    expect(fcResult.spilled).toBe(false);
    if (!fcResult.spilled) {
      const data = fcResult.data as {
        _totalFeatures: number;
        _returnedFeatures: number;
        features: unknown[];
      };
      expect(data._totalFeatures).toBe(30);
      expect(data._returnedFeatures).toBe(5);
      expect(data.features).toHaveLength(5);
    }

    const listResult = compactMlitResponse(
      { records: Array.from({ length: 12 }, (_, i) => ({ id: i })) },
      { maxItems: 4 }
    );
    expect(listResult.spilled).toBe(false);
    if (!listResult.spilled) {
      const data = listResult.data as { records: unknown[] };
      expect(data.records).toHaveLength(4);
    }
  });
});
