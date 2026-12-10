export interface LatLng {
  lat: number;
  lng: number;
}

export interface BBox {
  west: number;
  south: number;
  east: number;
  north: number;
}

export interface MeshCodes {
  mesh1: string;
  mesh2: string;
  mesh3: string;
}

export interface MeshBboxResult {
  meshCode: string;
  level: 1 | 2 | 3;
  bbox: BBox;
  bboxCsv: string;
  center: LatLng;
}

export interface SpatialQueryOptions {
  maxRadiusM?: number;
  maxAreaKm2?: number;
  digits?: number;
}

export interface SpatialQueryResult {
  center: LatLng;
  radiusM: number;
  bbox: BBox;
  bboxCsv: string;
  areaKm2: number;
  mesh: MeshCodes;
}

const EARTH_RADIUS_KM = 6371.0088;
const EARTH_RADIUS_M = EARTH_RADIUS_KM * 1000;
const MAX_JIS_LAT = 200 / 3; // 66.6666... deg (mesh1 latitude code 00..99)

export const DEFAULT_MAX_RADIUS_M = 10_000;
export const DEFAULT_MAX_AREA_KM2 = 500;

/**
 * Round a coordinate value to the specified number of decimal places,
 * normalizing -0 to 0.
 */
export function roundCoord(value: number, digits = 5): number {
  if (!Number.isFinite(value)) {
    throw new RangeError(`Expected a finite number, got: ${value}`);
  }
  if (!Number.isInteger(digits) || digits < 0 || digits > 15) {
    throw new RangeError(`digits must be an integer between 0 and 15, got: ${digits}`);
  }
  const factor = 10 ** digits;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) || rounded === 0 ? 0 : rounded;
}

/**
 * Convert WGS84 latitude/longitude to JIS X 0410 standard regional mesh codes
 * (1st: 4 digits, 2nd: 6 digits, 3rd: 8 digits).
 */
export function latLngToMesh(lat: number, lng: number): MeshCodes {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw new RangeError(`Latitude and longitude must be finite numbers (lat=${lat}, lng=${lng})`);
  }
  if (lat < 0 || lat >= MAX_JIS_LAT) {
    throw new RangeError(
      `Latitude out of JIS X 0410 mesh range [0, ${MAX_JIS_LAT.toFixed(6)}): ${lat}`
    );
  }
  if (lng < 100 || lng >= 200) {
    throw new RangeError(`Longitude out of JIS X 0410 mesh range [100, 200): ${lng}`);
  }

  // Compare with the representable grid boundary to avoid shifting nearby points.
  const latBoundary = Math.round(lat * 120);
  const lngBoundary = Math.round((lng - 100) * 80);
  const latUnits = lat < latBoundary / 120 ? latBoundary - 1 : latBoundary;
  const lngUnits = lng < 100 + lngBoundary / 80 ? lngBoundary - 1 : lngBoundary;

  const p = Math.floor(latUnits / 80);
  const u = Math.floor(lngUnits / 80);

  if (p < 0 || p > 99 || u < 0 || u > 99) {
    throw new RangeError(`Coordinate out of 2-digit primary mesh range (lat=${lat}, lng=${lng})`);
  }

  const latRem1 = latUnits % 80;
  const lngRem1 = lngUnits % 80;

  const q = Math.floor(latRem1 / 10);
  const v = Math.floor(lngRem1 / 10);

  const r = latRem1 % 10;
  const w = lngRem1 % 10;

  const mesh1 = `${String(p).padStart(2, "0")}${String(u).padStart(2, "0")}`;
  const mesh2 = `${mesh1}${q}${v}`;
  const mesh3 = `${mesh2}${r}${w}`;

  return { mesh1, mesh2, mesh3 };
}

/**
 * Reverse-calculate bbox and center coordinates from a 4/6/8-digit JIS X 0410 mesh code.
 */
export function meshToBbox(meshCode: string, digits?: number): MeshBboxResult {
  const code = meshCode.trim();
  if (!/^\d{4}$|^\d{6}$|^\d{8}$/.test(code)) {
    throw new RangeError(`Mesh code must be 4, 6, or 8 ASCII digits, got: "${meshCode}"`);
  }

  const p = Number(code.slice(0, 2));
  const u = Number(code.slice(2, 4));

  let southRaw: number;
  let northRaw: number;
  let westRaw: number;
  let eastRaw: number;
  let level: 1 | 2 | 3;

  if (code.length === 4) {
    level = 1;
    southRaw = p / 1.5;
    northRaw = (p + 1) / 1.5;
    westRaw = 100 + u;
    eastRaw = 100 + u + 1;
  } else {
    const q = Number(code[4]);
    const v = Number(code[5]);
    if (q < 0 || q > 7 || v < 0 || v > 7) {
      throw new RangeError(
        `Secondary mesh digits must be in range 0..7, got q=${q}, v=${v} in "${code}"`
      );
    }

    if (code.length === 6) {
      level = 2;
      southRaw = (p * 8 + q) / 12;
      northRaw = (p * 8 + q + 1) / 12;
      westRaw = 100 + u + v / 8;
      eastRaw = 100 + u + (v + 1) / 8;
    } else {
      level = 3;
      const r = Number(code[6]);
      const w = Number(code[7]);
      southRaw = (p * 80 + q * 10 + r) / 120;
      northRaw = (p * 80 + q * 10 + r + 1) / 120;
      westRaw = 100 + u + (v * 10 + w) / 80;
      eastRaw = 100 + u + (v * 10 + w + 1) / 80;
    }
  }

  const coordinate = (value: number) => digits === undefined ? value : roundCoord(value, digits);
  const bbox: BBox = {
    west: coordinate(westRaw),
    south: coordinate(southRaw),
    east: coordinate(eastRaw),
    north: coordinate(northRaw),
  };

  const center: LatLng = {
    lat: coordinate((southRaw + northRaw) / 2),
    lng: coordinate((westRaw + eastRaw) / 2),
  };

  return {
    meshCode: code,
    level,
    bbox,
    bboxCsv: `${bbox.west},${bbox.south},${bbox.east},${bbox.north}`,
    center,
  };
}

/**
 * Estimate the surface area of a WGS84 bounding box in square kilometers
 * using spherical surface area approximation.
 */
export function estimateBboxAreaKm2(bbox: BBox): number {
  const { west, south, east, north } = bbox;
  if (
    !Number.isFinite(west) ||
    !Number.isFinite(south) ||
    !Number.isFinite(east) ||
    !Number.isFinite(north)
  ) {
    throw new RangeError("BBox coordinates must be finite numbers");
  }
  if (south < -90 || north > 90 || west < -180 || east > 180) {
    throw new RangeError("BBox coordinates out of valid geographic bounds");
  }
  if (east <= west || north <= south) {
    return 0;
  }

  const degToRad = Math.PI / 180;
  const dLngRad = (east - west) * degToRad;
  const sinDiff = Math.sin(north * degToRad) - Math.sin(south * degToRad);

  return EARTH_RADIUS_KM * EARTH_RADIUS_KM * dLngRad * sinDiff;
}

/**
 * Build a validated spatial query (bbox, bboxCsv, areaKm2, JIS meshes) around a center point
 * with safety caps on search radius and bounding box area.
 */
export function buildSpatialQuery(
  center: LatLng,
  radiusM = 1000,
  options: SpatialQueryOptions = {}
): SpatialQueryResult {
  const maxRadiusM = options.maxRadiusM ?? DEFAULT_MAX_RADIUS_M;
  const maxAreaKm2 = options.maxAreaKm2 ?? DEFAULT_MAX_AREA_KM2;
  const digits = options.digits ?? 5;
  if (!Number.isFinite(maxRadiusM) || maxRadiusM <= 0 ||
      !Number.isFinite(maxAreaKm2) || maxAreaKm2 <= 0) {
    throw new RangeError("Search radius and area limits must be positive finite numbers");
  }

  if (!Number.isFinite(center.lat) || !Number.isFinite(center.lng)) {
    throw new RangeError("Center coordinates must be finite numbers");
  }
  if (center.lat < -90 || center.lat > 90 || center.lng < -180 || center.lng > 180) {
    throw new RangeError(
      `Center coordinates out of WGS84 range (lat=${center.lat}, lng=${center.lng})`
    );
  }
  if (!Number.isFinite(radiusM) || radiusM <= 0) {
    throw new RangeError(`radiusM must be a positive finite number, got: ${radiusM}`);
  }
  if (radiusM > maxRadiusM) {
    throw new RangeError(
      `radiusM (${radiusM}m) exceeds maximum safety limit (${maxRadiusM}m)`
    );
  }

  const mesh = latLngToMesh(center.lat, center.lng);
  const radToDeg = 180 / Math.PI;
  const angularRadius = radiusM / EARTH_RADIUS_M;
  const dLat = angularRadius * radToDeg;
  const ratio = Math.sin(angularRadius) / Math.cos(center.lat / radToDeg);
  if (angularRadius >= Math.PI / 2 || center.lat + dLat >= 90 || ratio >= 1) {
    throw new RangeError("Search radius exceeds the supported bounding box range");
  }
  const dLng = Math.asin(ratio) * radToDeg;
  const bounds: BBox = {
    west: center.lng - dLng,
    south: center.lat - dLat,
    east: center.lng + dLng,
    north: center.lat + dLat,
  };
  if (bounds.west < -180 || bounds.east > 180) {
    throw new RangeError("A single bounding box cannot cross the antimeridian");
  }
  if (bounds.west >= bounds.east || bounds.south >= bounds.north) {
    throw new RangeError("Search radius is too small to represent as a bounding box");
  }
  // Validate precision and round outwards so returned bounds cover the search.
  roundCoord(0, digits);
  const scale = 10 ** digits;
  const bbox: BBox = {
    west: Math.floor(bounds.west * scale) / scale || 0,
    south: Math.floor(bounds.south * scale) / scale || 0,
    east: Math.ceil(bounds.east * scale) / scale || 0,
    north: Math.ceil(bounds.north * scale) / scale || 0,
  };

  const area = Math.max(estimateBboxAreaKm2(bounds), estimateBboxAreaKm2(bbox));
  if (area > maxAreaKm2) {
    throw new RangeError(
      "Estimated bbox area (" + area + " km²) exceeds maximum safety limit (" + maxAreaKm2 + " km²)"
    );
  }
  const areaKm2 = roundCoord(area, 4);

  return {
    center: {
      lat: roundCoord(center.lat, digits),
      lng: roundCoord(center.lng, digits),
    },
    radiusM,
    bbox,
    bboxCsv: `${bbox.west},${bbox.south},${bbox.east},${bbox.north}`,
    areaKm2,
    mesh,
  };
}
