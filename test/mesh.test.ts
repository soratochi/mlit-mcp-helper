import { describe, expect, it } from "vitest";
import {
  buildSpatialQuery,
  estimateBboxAreaKm2,
  latLngToMesh,
  meshToBbox,
  roundCoord,
} from "../src/spatial/mesh.js";

describe("spatial/mesh", () => {
  it("normalizes -0 to 0 in roundCoord", () => {
    expect(Object.is(roundCoord(-0.000001, 5), 0)).toBe(true);
    expect(Object.is(roundCoord(-0, 5), 0)).toBe(true);
    expect(roundCoord(139.7454329, 5)).toBe(139.74543);
  });

  it("computes JIS X 0410 meshes for Tokyo Tower and Tokyo Station", () => {
    const tokyoTower = latLngToMesh(35.658581, 139.745433);
    expect(tokyoTower).toEqual({
      mesh1: "5339",
      mesh2: "533935",
      mesh3: "53393599",
    });

    const tokyoStation = latLngToMesh(35.681236, 139.767125);
    expect(tokyoStation).toEqual({
      mesh1: "5339",
      mesh2: "533946",
      mesh3: "53394611",
    });
  });

  it("handles floating-point boundary precision without falling into the previous mesh", () => {
    // Exact boundary of 53394400: lat = 53.5 / 1.5 (35.666666666666664), lng = 139.5
    const latBoundary = 53.5 / 1.5;
    const lngBoundary = 139.5;
    expect(latLngToMesh(latBoundary - 1e-12, lngBoundary - 1e-12).mesh3).not.toBe("53394400");
    expect(latLngToMesh(latBoundary, lngBoundary)).toEqual({
      mesh1: "5339",
      mesh2: "533944",
      mesh3: "53394400",
    });
  });

  it("throws RangeError for coordinates outside JIS mesh range", () => {
    expect(() => latLngToMesh(-1, 139.7)).toThrow(RangeError);
    expect(() => latLngToMesh(70, 139.7)).toThrow(RangeError);
    expect(() => latLngToMesh(35.6, 99.9)).toThrow(RangeError);
    expect(() => latLngToMesh(35.6, 200)).toThrow(RangeError);
  });

  it("round-trips meshToBbox and latLngToMesh for 4-, 6-, and 8-digit mesh codes", () => {
    for (const code of ["5339", "533946", "53394611"] as const) {
      const res = meshToBbox(code);
      expect(res.bbox.east).toBeGreaterThan(res.bbox.west);
      expect(res.bbox.north).toBeGreaterThan(res.bbox.south);

      const roundTripped = latLngToMesh(res.center.lat, res.center.lng);
      if (code.length === 4) expect(roundTripped.mesh1).toBe(code);
      if (code.length === 6) expect(roundTripped.mesh2).toBe(code);
      if (code.length === 8) expect(roundTripped.mesh3).toBe(code);
    }
  });

  it("rejects invalid mesh codes and out-of-range secondary mesh digits", () => {
    expect(() => meshToBbox("533980")).toThrow(RangeError);
    expect(() => meshToBbox("533909")).toThrow(RangeError);
    expect(() => meshToBbox("53398011")).toThrow(RangeError);
    expect(() => meshToBbox("123")).toThrow(RangeError);
    expect(() => meshToBbox("abcdefgh")).toThrow(RangeError);
  });

  it("estimates bbox area accurately for a 3rd mesh cell around Tokyo", () => {
    const { bbox } = meshToBbox("53394611");
    const areaKm2 = estimateBboxAreaKm2(bbox);
    // Standard 3rd mesh at 35.68°N is ~1.047 km²
    expect(areaKm2).toBeGreaterThan(0.95);
    expect(areaKm2).toBeLessThan(1.15);
  });

  it("builds spatial query and enforces radius and area safety caps", () => {
    const query = buildSpatialQuery({ lat: 35.681236, lng: 139.767125 }, 1000);
    expect(query.radiusM).toBe(1000);
    expect(query.mesh.mesh3).toBe("53394611");
    expect(query.areaKm2).toBeGreaterThan(3.5);
    expect(query.areaKm2).toBeLessThan(4.5);
    expect(query.bboxCsv).toBe(
      `${query.bbox.west},${query.bbox.south},${query.bbox.east},${query.bbox.north}`
    );

    // Radius exceeds default 10,000m cap
    expect(() =>
      buildSpatialQuery({ lat: 35.681236, lng: 139.767125 }, 10_001)
    ).toThrow(RangeError);

    // Area exceeds custom cap even when radius is within maxRadiusM
    expect(() =>
      buildSpatialQuery({ lat: 35.681236, lng: 139.767125 }, 5000, {
        maxRadiusM: 10_000,
        maxAreaKm2: 50,
      })
    ).toThrow(RangeError);
  });
});
