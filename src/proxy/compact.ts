import crypto from "node:crypto";
import path from "node:path";
import { roundCoord } from "../spatial/mesh.js";
import { writeManagedFile } from "./storage.js";

export type GeometryMode = "none" | "centroid" | "bbox" | "rounded";

export type SpillFileWriter = (filePath: string, content: string) => void;

export interface CompactOptions {
  geometryMode?: GeometryMode;
  maxItems?: number;
  maxBytes?: number;
  coordDigits?: number;
  spillDir?: string;
  writeSpillFile?: SpillFileWriter;
  forceSpill?: boolean;
}

export interface SpillSummary {
  totalItems: number;
  geometryTypes: string[];
  propertyKeys: string[];
  sampleItems: unknown[];
}

export type CompactResult =
  | {
      spilled: false;
      geometryMode: GeometryMode;
      fallbackApplied: boolean;
      rawBytes: number;
      bytes: number;
      data: unknown;
    }
  | {
      spilled: true;
      geometryMode: GeometryMode;
      fallbackApplied: boolean;
      rawBytes: number;
      savedPath: string;
      summary: SpillSummary;
      hint: string;
    };

export const DEFAULT_GEOMETRY_MODE: GeometryMode = "centroid";
export const DEFAULT_MAX_ITEMS = 20;
export const DEFAULT_MAX_BYTES = 12_000;
export const DEFAULT_COORD_DIGITS = 5;

const GEOJSON_GEOMETRY_TYPES = new Set([
  "Point",
  "MultiPoint",
  "LineString",
  "MultiLineString",
  "Polygon",
  "MultiPolygon",
  "GeometryCollection",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isGeoJsonGeometry(value: unknown): value is Record<string, unknown> & { type: string } {
  if (!isPlainObject(value)) return false;
  if (typeof value.type !== "string" || !GEOJSON_GEOMETRY_TYPES.has(value.type)) {
    return false;
  }
  if (value.type === "GeometryCollection") {
    return Array.isArray(value.geometries);
  }
  return Array.isArray(value.coordinates);
}

function isFeatureCollection(
  value: unknown
): value is Record<string, unknown> & { type: "FeatureCollection"; features: unknown[] } {
  return (
    isPlainObject(value) &&
    value.type === "FeatureCollection" &&
    Array.isArray(value.features)
  );
}

interface BBoxAccum {
  west: number;
  south: number;
  east: number;
  north: number;
  count: number;
}

function collectCoordsIntoBbox(coords: unknown, acc: BBoxAccum): void {
  if (!Array.isArray(coords) || coords.length === 0) return;

  if (typeof coords[0] === "number" && typeof coords[1] === "number") {
    const lng = coords[0];
    const lat = coords[1];
    if (Number.isFinite(lng) && Number.isFinite(lat)) {
      if (lng < acc.west) acc.west = lng;
      if (lng > acc.east) acc.east = lng;
      if (lat < acc.south) acc.south = lat;
      if (lat > acc.north) acc.north = lat;
      acc.count += 1;
    }
    return;
  }

  for (const item of coords) {
    collectCoordsIntoBbox(item, acc);
  }
}

function collectGeometryBbox(geom: Record<string, unknown>, acc: BBoxAccum): void {
  if (geom.type === "GeometryCollection" && Array.isArray(geom.geometries)) {
    for (const child of geom.geometries) {
      if (isPlainObject(child)) {
        collectGeometryBbox(child, acc);
      }
    }
    return;
  }
  collectCoordsIntoBbox(geom.coordinates, acc);
}

function roundCoordinates(coords: unknown, digits: number): unknown {
  if (!Array.isArray(coords)) return coords;
  if (coords.length > 0 && typeof coords[0] === "number") {
    return coords.map((n) => (typeof n === "number" && Number.isFinite(n) ? roundCoord(n, digits) : n));
  }
  return coords.map((item) => roundCoordinates(item, digits));
}

function compactGeometry(
  geom: Record<string, unknown> & { type: string },
  mode: GeometryMode,
  digits: number
): unknown {
  if (mode === "none") {
    return undefined;
  }

  if (mode === "rounded") {
    if (geom.type === "GeometryCollection" && Array.isArray(geom.geometries)) {
      return {
        type: "GeometryCollection",
        geometries: geom.geometries.map((child) =>
          isGeoJsonGeometry(child) ? compactGeometry(child, mode, digits) : child
        ),
      };
    }
    return {
      type: geom.type,
      coordinates: roundCoordinates(geom.coordinates, digits),
    };
  }

  const acc: BBoxAccum = {
    west: Infinity,
    south: Infinity,
    east: -Infinity,
    north: -Infinity,
    count: 0,
  };
  collectGeometryBbox(geom, acc);

  if (acc.count === 0) {
    return { type: geom.type };
  }

  const west = roundCoord(acc.west, digits);
  const south = roundCoord(acc.south, digits);
  const east = roundCoord(acc.east, digits);
  const north = roundCoord(acc.north, digits);

  if (mode === "bbox") {
    return {
      type: geom.type,
      bbox: [west, south, east, north],
    };
  }

  // mode === "centroid"
  return {
    type: geom.type,
    centroid: {
      lat: roundCoord((acc.south + acc.north) / 2, digits),
      lng: roundCoord((acc.west + acc.east) / 2, digits),
    },
  };
}

function compactValue(
  value: unknown,
  mode: GeometryMode,
  maxItems: number,
  digits: number
): unknown {
  if (value === null || value === undefined || value === "") {
    return undefined;
  }
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "string") {
    return value;
  }

  // Detect GeoJSON geometry FIRST before generic object/array traversal
  if (isGeoJsonGeometry(value)) {
    return compactGeometry(value, mode, digits);
  }

  // FeatureCollection handling with counts
  if (isFeatureCollection(value)) {
    const totalFeatures = value.features.length;
    const sliced = value.features.slice(0, maxItems);
    const compactedFeatures = sliced
      .map((f) => compactValue(f, mode, maxItems, digits))
      .filter((f) => f !== undefined);

    const out: Record<string, unknown> = Object.assign(Object.create(null), {
      type: "FeatureCollection",
      _totalFeatures: totalFeatures,
      _returnedFeatures: compactedFeatures.length,
    });

    for (const [k, v] of Object.entries(value)) {
      if (k === "type" || k === "features" || k === "_totalFeatures" || k === "_returnedFeatures") continue;
      if (k === "bbox" && Array.isArray(v)) {
        out[k] = roundCoordinates(v, digits);
        continue;
      }
      const compacted = compactValue(v, mode, maxItems, digits);
      if (compacted !== undefined) {
        out[k] = compacted;
      }
    }

    out.features = compactedFeatures;
    return out;
  }

  if (Array.isArray(value)) {
    const sliced = value.slice(0, maxItems);
    const out: unknown[] = [];
    for (const item of sliced) {
      const compacted = compactValue(item, mode, maxItems, digits);
      if (compacted !== undefined) {
        out.push(compacted);
      }
    }
    return out;
  }

  if (isPlainObject(value)) {
    const out: Record<string, unknown> = Object.create(null);
    for (const [k, v] of Object.entries(value)) {
      if (v === null || v === undefined || v === "") continue;
      if (k === "bbox" && Array.isArray(v) && v.every((n) => typeof n === "number")) {
        out[k] = roundCoordinates(v, digits);
        continue;
      }
      const compacted = compactValue(v, mode, maxItems, digits);
      if (compacted !== undefined) {
        out[k] = compacted;
      }
    }
    return out;
  }

  return value;
}

export function writeSpillFile(filePath: string, content: string): void {
  writeManagedFile(filePath, content, /^mlit-spill-[a-f0-9]{16}\.(json|txt)$/, 24 * 60 * 60 * 1000);
}

function truncateLongStrings(value: unknown, maxLen = 120): unknown {
  if (typeof value === "string") {
    return value.length > maxLen ? `${value.slice(0, maxLen)}...` : value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 5).map((item) => truncateLongStrings(item, maxLen));
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = Object.create(null);
    const entries = Object.entries(value).slice(0, 20);
    for (const [k, v] of entries) {
      out[k] = truncateLongStrings(v, maxLen);
    }
    return out;
  }
  return value;
}

function buildSpillSummary(raw: unknown, digits: number): SpillSummary {
  const geometryTypes = new Set<string>();
  const propertyKeys = new Set<string>();

  const scan = (node: unknown, depth: number): void => {
    if (depth > 8 || node === null || node === undefined) return;
    if (isGeoJsonGeometry(node)) {
      geometryTypes.add(node.type);
      if (node.type === "GeometryCollection" && Array.isArray(node.geometries)) {
        for (const child of node.geometries) {
          scan(child, depth + 1);
        }
      }
      return;
    }
    if (Array.isArray(node)) {
      const scanLimit = Math.min(node.length, 200);
      for (let i = 0; i < scanLimit; i += 1) {
        scan(node[i], depth + 1);
      }
      return;
    }
    if (isPlainObject(node)) {
      if (node.type === "Feature" && isPlainObject(node.properties)) {
        for (const key of Object.keys(node.properties)) {
          if (propertyKeys.size < 50) propertyKeys.add(key);
        }
      }
      for (const [k, v] of Object.entries(node)) {
        if (k === "properties" && isPlainObject(v)) {
          for (const pk of Object.keys(v)) {
            if (propertyKeys.size < 50) propertyKeys.add(pk);
          }
        } else {
          scan(v, depth + 1);
        }
      }
    }
  };

  scan(raw, 0);

  let totalItems = 1;
  let sampleSource: unknown[] = [];

  if (isFeatureCollection(raw)) {
    totalItems = raw.features.length;
    sampleSource = raw.features.slice(0, 3);
  } else if (Array.isArray(raw)) {
    totalItems = raw.length;
    sampleSource = raw.slice(0, 3);
    for (const item of raw.slice(0, 50)) {
      if (isPlainObject(item)) {
        for (const k of Object.keys(item)) {
          if (propertyKeys.size < 50) propertyKeys.add(k);
        }
      }
    }
  } else if (isPlainObject(raw)) {
    const arrayField = Object.values(raw).find((v) => Array.isArray(v));
    if (Array.isArray(arrayField)) {
      totalItems = arrayField.length;
      sampleSource = arrayField.slice(0, 3);
      for (const item of arrayField.slice(0, 50)) {
        if (isPlainObject(item)) {
          for (const k of Object.keys(item)) {
            if (propertyKeys.size < 50) propertyKeys.add(k);
          }
        }
      }
    } else {
      for (const k of Object.keys(raw)) {
        if (propertyKeys.size < 50) propertyKeys.add(k);
      }
      sampleSource = [raw];
    }
  }

  const sampleItems = sampleSource
    .map((item) => truncateLongStrings(compactValue(item, "centroid", 3, digits)))
    .filter((item) => item !== undefined);

  return {
    totalItems,
    geometryTypes: [...geometryTypes].sort(),
    propertyKeys: [...propertyKeys].sort(),
    sampleItems,
  };
}

/**
 * Compact an MLIT Geospatial MCP response (GeoJSON / JSON):
 * - Stage 1: Round coordinates and strip null / undefined / empty string (keeping 0 and false).
 * - Stage 2: Compact GeoJSON geometries, trim arrays to maxItems, auto-fallback rounded -> centroid.
 * - Stage 3: Spill raw JSON to disk when compacted payload still exceeds maxBytes.
 */
export function compactMlitResponse(
  raw: unknown,
  options: CompactOptions = {}
): CompactResult {
  const requestedMode: GeometryMode = options.geometryMode ?? DEFAULT_GEOMETRY_MODE;
  const maxItems = Math.max(1, options.maxItems ?? DEFAULT_MAX_ITEMS);
  const maxBytes = Math.max(128, options.maxBytes ?? DEFAULT_MAX_BYTES);
  const digits = options.coordDigits ?? DEFAULT_COORD_DIGITS;
  const spillDir = options.spillDir ?? process.env.MLIT_SPILL_DIR ?? path.resolve(".cache/spill");
  const writeFile = options.writeSpillFile ?? writeSpillFile;

  const rawJson = JSON.stringify(raw) ?? "null";
  const rawBytes = Buffer.byteLength(rawJson, "utf8");

  let appliedMode: GeometryMode = requestedMode;
  let fallbackApplied = false;

  let compacted = compactValue(raw, appliedMode, maxItems, digits);
  let compactedJson = JSON.stringify(compacted) ?? "null";
  let compactedBytes = Buffer.byteLength(compactedJson, "utf8");

  // Auto-fallback from "rounded" to "centroid" if still too large
  if (appliedMode === "rounded" && compactedBytes > maxBytes) {
    appliedMode = "centroid";
    fallbackApplied = true;
    compacted = compactValue(raw, appliedMode, maxItems, digits);
    compactedJson = JSON.stringify(compacted) ?? "null";
    compactedBytes = Buffer.byteLength(compactedJson, "utf8");
  }

  // Stage 3: Spill-to-disk if still exceeding maxBytes
  if (options.forceSpill || compactedBytes > maxBytes) {
    const hash = crypto.createHash("sha256").update(rawJson).digest("hex").slice(0, 16);
    const savedPath = path.join(spillDir, "mlit-spill-" + hash + ".json");
    writeFile(savedPath, rawJson);

    const summary = buildSpillSummary(raw, digits);
    return {
      spilled: true,
      geometryMode: appliedMode,
      fallbackApplied,
      rawBytes,
      savedPath,
      summary,
      hint:
        "The response exceeded the byte budget. " +
        `Full raw JSON (${rawBytes} bytes) was saved to ${savedPath}. ` +
        `Narrow your bbox/radius, lower max_items, use geometry_mode="none", or read the saved file.`,
    };
  }

  return {
    spilled: false,
    geometryMode: appliedMode,
    fallbackApplied,
    rawBytes,
    bytes: compactedBytes,
    data: compacted,
  };
}
