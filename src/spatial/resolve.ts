import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { latLngToMesh, type BBox, type LatLng, type MeshCodes } from "./mesh.js";

/**
 * Tuple layout in municipalities.min.json:
 * [jis5, prefNum, name, parentCity, kind(0|1|2), lat, lng, west, south, east, north]
 */
export type MunicipalityTuple = [
  jis5: string,
  prefNum: number,
  name: string,
  parentCity: string | null,
  kind: 0 | 1 | 2,
  lat: number,
  lng: number,
  west: number,
  south: number,
  east: number,
  north: number,
];

export interface MunicipalityDictData {
  version?: string | number;
  source?: string;
  generatedAt?: string;
  prefs: string[] | Record<string, string>;
  records?: MunicipalityTuple[];
  items?: MunicipalityTuple[];
  duplicates?: Record<string, string[]>;
  aliases?: Record<string, string | string[]>;
}

export type MunicipalityKind = "municipality" | "designated_city" | "ward";

export interface WardSummary {
  jis5: string;
  name: string;
  fullName: string;
  center: LatLng;
}

export interface MunicipalityRecord {
  jis5: string;
  prefCode: string;
  prefName: string;
  name: string;
  parentCity: string | null;
  fullName: string;
  kind: MunicipalityKind;
  center: LatLng;
  bbox: BBox;
  mesh: MeshCodes;
  wards?: WardSummary[];
}

export interface ResolveOptions {
  limit?: number;
}

export type ResolveResult =
  | {
      status: "resolved";
      query: string;
      matchedBy:
        | "jis_code"
        | "alias"
        | "exact"
        | "county_stripped"
        | "suffix_omitted"
        | "partial";
      municipality: MunicipalityRecord;
    }
  | {
      status: "ambiguous";
      query: string;
      matchedBy:
        | "alias"
        | "exact"
        | "county_stripped"
        | "suffix_omitted"
        | "partial";
      totalCandidates: number;
      candidates: MunicipalityRecord[];
      hint: string;
    }
  | {
      status: "not_found";
      query: string;
      hint: string;
    };

export interface MunicipalityResolverOptions {
  dictPath?: string;
  data?: MunicipalityDictData;
}

const VARIANT_CHAR_MAP: Record<string, string> = {
  ヶ: "ケ",
  ケ: "ケ",
  ヵ: "ケ",
  ガ: "ケ",
  桧: "檜",
  澤: "沢",
  櫻: "桜",
  濱: "浜",
  廣: "広",
  邊: "辺",
  邉: "辺",
  龍: "竜",
};

const VARIANT_REGEX = /[ヶケヵガ桧澤櫻濱廣邊邉龍]/g;
const SEPARATOR_REGEX = /[\s\u3000・･,、./／\-－ー_―‐]+/g;

/**
 * Normalize Japanese area text: NFKC, strip whitespace/separators,
 * and unify frequent kanji/kana variants.
 */
export function normalizeAreaText(input: string): string {
  const nfkc = input.normalize("NFKC");
  const stripped = nfkc.replace(SEPARATOR_REGEX, "");
  return stripped.replace(VARIANT_REGEX, (ch) => VARIANT_CHAR_MAP[ch] ?? ch);
}

function decodeKind(kind: 0 | 1 | 2): MunicipalityKind {
  if (kind === 1) return "designated_city";
  if (kind === 2) return "ward";
  return "municipality";
}

function shortenPrefName(prefName: string): string {
  if (prefName === "北海道") return "北海道";
  if (prefName === "東京都") return "東京";
  if (prefName === "京都府") return "京都";
  if (prefName === "大阪府") return "大阪";
  return prefName.endsWith("県") ? prefName.slice(0, -1) : prefName;
}

function stripMunicipalSuffix(name: string): string {
  return name.replace(/[市区町村]$/, "");
}

function lookupPrefName(
  prefs: string[] | Record<string, string>,
  prefNum: number
): string {
  if (Array.isArray(prefs)) {
    return prefs[prefNum - 1] ?? prefs[prefNum] ?? String(prefNum).padStart(2, "0");
  }
  const padded = String(prefNum).padStart(2, "0");
  return prefs[padded] ?? prefs[String(prefNum)] ?? padded;
}

function defaultDictPath(): string {
  if (process.env.MLIT_MUNICIPALITY_DICT) {
    return path.resolve(process.env.MLIT_MUNICIPALITY_DICT);
  }
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, "../../data/municipalities.min.json");
}

function addToIndex(
  index: Map<string, MunicipalityRecord[]>,
  key: string,
  record: MunicipalityRecord
): void {
  if (!key) return;
  const list = index.get(key);
  if (!list) {
    index.set(key, [record]);
    return;
  }
  if (!list.some((item) => item.jis5 === record.jis5)) {
    list.push(record);
  }
}

function sortRecords(records: MunicipalityRecord[]): MunicipalityRecord[] {
  return [...records].sort((a, b) => a.jis5.localeCompare(b.jis5));
}

export class MunicipalityResolver {
  private readonly dictPath: string;
  private readonly inlineData?: MunicipalityDictData;
  private loaded = false;

  private records: MunicipalityRecord[] = [];
  private searchNames = new Map<string, string[]>();
  private byJis5 = new Map<string, MunicipalityRecord>();
  private exactIndex = new Map<string, MunicipalityRecord[]>();
  private suffixOmittedIndex = new Map<string, MunicipalityRecord[]>();
  private aliasIndex = new Map<string, string[]>();
  private prefPrefixes: Array<{ prefix: string; prefCode: string }> = [];

  constructor(options: MunicipalityResolverOptions = {}) {
    this.dictPath = options.dictPath ? path.resolve(options.dictPath) : defaultDictPath();
    this.inlineData = options.data;
  }

  public isLoaded(): boolean {
    return this.loaded;
  }

  public ensureLoaded(): void {
    if (this.loaded) return;

    let rawData: MunicipalityDictData;
    if (this.inlineData) {
      rawData = this.inlineData;
    } else {
      if (!fs.existsSync(this.dictPath)) {
        throw new Error(
          `Municipality dictionary not found at "${this.dictPath}". ` +
            `Generate it using scripts/build-municipality-dict.py or set MLIT_MUNICIPALITY_DICT.`
        );
      }
      const text = fs.readFileSync(this.dictPath, "utf8");
      rawData = JSON.parse(text) as MunicipalityDictData;
    }

    this.buildIndexes(rawData);
    this.loaded = true;
  }

  private buildIndexes(data: MunicipalityDictData): void {
    this.records = [];
    this.byJis5.clear();
    this.searchNames.clear();
    this.exactIndex.clear();
    this.suffixOmittedIndex.clear();
    this.aliasIndex.clear();
    this.prefPrefixes = [];

    const prefPrefixMap = new Map<string, string>();
    const prefixes = Array.isArray(data.prefs)
      ? data.prefs.map((name, index) => [String(index + 1), name])
      : Object.entries(data.prefs);
    for (const [code, name] of prefixes) {
      if (!name) continue;
      prefPrefixMap.set(normalizeAreaText(name), code.padStart(2, "0"));
      prefPrefixMap.set(normalizeAreaText(shortenPrefName(name)), code.padStart(2, "0"));
    }
    const wardsByParent = new Map<string, WardSummary[]>();
    const tuples = data.records ?? data.items ?? [];

    for (const tuple of tuples) {
      const [jis5, prefNum, name, rawParentCity, kindNum, lat, lng, west, south, east, north] =
        tuple;
      const prefCode = String(prefNum).padStart(2, "0");
      const prefName = lookupPrefName(data.prefs, prefNum);
      const parentCity = rawParentCity && rawParentCity.trim().length > 0 ? rawParentCity : null;
      const kind = decodeKind(kindNum);
      const fullName = parentCity
        ? `${prefName}${parentCity}${name}`
        : `${prefName}${name}`;

      const record: MunicipalityRecord = {
        jis5,
        prefCode,
        prefName,
        name,
        parentCity,
        fullName,
        kind,
        center: { lat, lng },
        bbox: { west, south, east, north },
        mesh: latLngToMesh(lat, lng),
      };

      this.records.push(record);
      this.byJis5.set(jis5, record);

      const normPref = normalizeAreaText(prefName);
      const normShortPref = normalizeAreaText(shortenPrefName(prefName));
      prefPrefixMap.set(normPref, prefCode);
      prefPrefixMap.set(normShortPref, prefCode);

      if (kind === "ward" && parentCity) {
        const parentKey = `${prefCode}:${parentCity}`;
        const list = wardsByParent.get(parentKey) ?? [];
        list.push({
          jis5,
          name,
          fullName,
          center: { lat, lng },
        });
        wardsByParent.set(parentKey, list);
      }
    }

    // Attach wards to designated cities
    for (const record of this.records) {
      if (record.kind === "designated_city") {
        const wards = wardsByParent.get(`${record.prefCode}:${record.name}`);
        if (wards && wards.length > 0) {
          record.wards = [...wards].sort((a, b) => a.jis5.localeCompare(b.jis5));
        } else {
          record.wards = [];
        }
      }
    }

    // Build exact and suffix-omitted indexes
    for (const record of this.records) {
      const normPref = normalizeAreaText(record.prefName);
      const normShortPref = normalizeAreaText(shortenPrefName(record.prefName));
      const normName = normalizeAreaText(record.name);
      const normParent = record.parentCity ? normalizeAreaText(record.parentCity) : "";
      const normParentNoCity = normParent.endsWith("市")
        ? normParent.slice(0, -1)
        : normParent;

      // Exact match keys:
      // 1. Full name
      const normFull = normalizeAreaText(record.fullName);
      this.searchNames.set(record.jis5, [normName, normFull, normParent + normName]);
      addToIndex(this.exactIndex, normFull, record);
      // 2. Shortened pref + name (or short pref + parent + name)
      if (normParent) {
        addToIndex(this.exactIndex, `${normShortPref}${normParent}${normName}`, record);
        addToIndex(this.exactIndex, `${normPref}${normParentNoCity}${normName}`, record);
        addToIndex(this.exactIndex, `${normShortPref}${normParentNoCity}${normName}`, record);
        // 3. Designated city + ward
        addToIndex(this.exactIndex, `${normParent}${normName}`, record);
        // 4. Designated city without 市 + ward
        addToIndex(this.exactIndex, `${normParentNoCity}${normName}`, record);
        // Also pref + ward name for convenience
        addToIndex(this.exactIndex, `${normPref}${normName}`, record);
        addToIndex(this.exactIndex, `${normShortPref}${normName}`, record);
      } else {
        addToIndex(this.exactIndex, `${normShortPref}${normName}`, record);
      }
      // 5. Standalone name
      addToIndex(this.exactIndex, normName, record);

      // Suffix-omitted keys (strip trailing 市/区/町/村)
      const normStem = stripMunicipalSuffix(normName);
      if (normStem.length > 0 && normStem !== normName) {
        if (normParent) {
          addToIndex(this.suffixOmittedIndex, `${normPref}${normParent}${normStem}`, record);
          addToIndex(this.suffixOmittedIndex, `${normShortPref}${normParent}${normStem}`, record);
          addToIndex(this.suffixOmittedIndex, `${normParent}${normStem}`, record);
          addToIndex(this.suffixOmittedIndex, `${normParentNoCity}${normStem}`, record);
        } else {
          addToIndex(this.suffixOmittedIndex, `${normPref}${normStem}`, record);
          addToIndex(this.suffixOmittedIndex, `${normShortPref}${normStem}`, record);
        }
        addToIndex(this.suffixOmittedIndex, normStem, record);
      }
    }

    // Build alias index
    if (data.aliases) {
      for (const [aliasKey, target] of Object.entries(data.aliases)) {
        const normKey = normalizeAreaText(aliasKey);
        if (!normKey) continue;
        const targets = Array.isArray(target) ? target : [target];
        const existing = this.aliasIndex.get(normKey) ?? [];
        for (const t of targets) {
          if (!existing.includes(t)) {
            existing.push(t);
          }
        }
        this.aliasIndex.set(normKey, existing);
      }
    }

    // Sort prefecture prefixes longest-first so "京都府" matches before "京都"
    this.prefPrefixes = [...prefPrefixMap.entries()]
      .map(([prefix, prefCode]) => ({ prefix, prefCode }))
      .sort((a, b) => b.prefix.length - a.prefix.length);
  }

  private formatMatches(
    query: string,
    matchedBy: "alias" | "exact" | "county_stripped" | "suffix_omitted" | "partial",
    matches: MunicipalityRecord[],
    limit: number
  ): ResolveResult {
    const sorted = sortRecords(matches);
    if (sorted.length === 1) {
      return {
        status: "resolved",
        query,
        matchedBy,
        municipality: sorted[0],
      };
    }
    const capped = sorted.slice(0, limit);
    return {
      status: "ambiguous",
      query,
      matchedBy,
      totalCandidates: sorted.length,
      candidates: capped,
      hint:
        `Multiple municipalities (${sorted.length}) matched "${query}". ` +
        `Specify prefecture name (e.g. "${capped[0].fullName}") or 5-digit JIS code (e.g. "${capped[0].jis5}").`,
    };
  }

  public resolve(query: string, options: ResolveOptions = {}): ResolveResult {
    this.ensureLoaded();

    const limit = Math.max(1, options.limit ?? 15);
    const trimmed = query.trim();
    if (!trimmed) {
      return {
        status: "not_found",
        query,
        hint: "Provide a municipality name (e.g. 東京都北区, 横浜市) or 5-digit JIS code (e.g. 13117).",
      };
    }

    // 1. Direct 5-digit or 6-digit JIS code (supports full-width digits)
    const compactDigits = trimmed.normalize("NFKC").replace(/[\s\-_]+/g, "");
    if (/^\d{5,6}$/.test(compactDigits)) {
      const jis5 = compactDigits.slice(0, 5);
      if (compactDigits.length === 6) {
        const sum = [...jis5].reduce((total, digit, index) => total + Number(digit) * (6 - index), 0);
        const checkDigit = (11 - (sum % 11)) % 10;
        if (Number(compactDigits[5]) !== checkDigit) {
          return { status: "not_found", query, hint: "Invalid check digit for the municipality code." };
        }
      }
      const found = this.byJis5.get(jis5);
      if (found) {
        return {
          status: "resolved",
          query,
          matchedBy: "jis_code",
          municipality: found,
        };
      }
      return {
        status: "not_found",
        query,
        hint: `JIS code "${jis5}" was not found in the municipality dictionary.`,
      };
    }

    const normQuery = normalizeAreaText(trimmed);
    if (!normQuery) return { status: "not_found", query, hint: "Provide a municipality name or code." };

    const exactMatches = this.exactIndex.get(normQuery);

    // 2. Alias dictionary
    const aliasTargets = this.aliasIndex.get(normQuery);
    if (aliasTargets && aliasTargets.length > 0) {
      const aliasMatches: MunicipalityRecord[] = [];
      for (const target of aliasTargets) {
        const byCode = this.byJis5.get(target);
        if (byCode) {
          if (!aliasMatches.some((m) => m.jis5 === byCode.jis5)) {
            aliasMatches.push(byCode);
          }
          continue;
        }
        const byExact = this.exactIndex.get(normalizeAreaText(target));
        if (byExact) {
          for (const rec of byExact) {
            if (!aliasMatches.some((m) => m.jis5 === rec.jis5)) {
              aliasMatches.push(rec);
            }
          }
        }
      }
      for (const match of exactMatches ?? []) {
        if (!aliasMatches.some((record) => record.jis5 === match.jis5)) aliasMatches.push(match);
      }
      if (aliasMatches.length > 0) {
        return this.formatMatches(query, "alias", aliasMatches, limit);
      }
    }

    // 3. Exact match
    if (exactMatches && exactMatches.length > 0) {
      return this.formatMatches(query, "exact", exactMatches, limit);
    }

    // 4. County (郡) removal (e.g. 愛知県西春日井郡豊山町 -> 愛知県豊山町)
    if (normQuery.includes("郡")) {
      const strippedQueries = this.stripCountyVariants(normQuery);
      for (const candidateKey of strippedQueries) {
        const countyMatches =
          this.exactIndex.get(candidateKey) ?? this.suffixOmittedIndex.get(candidateKey);
        if (countyMatches && countyMatches.length > 0) {
          return this.formatMatches(query, "county_stripped", countyMatches, limit);
        }
      }
    }

    // 5. Trailing 市/区/町/村 omission match
    const suffixMatches = this.suffixOmittedIndex.get(normQuery);
    if (suffixMatches && suffixMatches.length > 0) {
      return this.formatMatches(query, "suffix_omitted", suffixMatches, limit);
    }

    // 6. Prefecture prefix + partial match (and general partial match fallback)
    const prefMatch = this.matchPrefPrefix(normQuery);
    if (prefMatch) {
      const { prefCode, rest } = prefMatch;
      const inPref = this.records.filter((r) => r.prefCode === prefCode);
      if (rest.length === 0) {
        if (inPref.length > 0) {
          return this.formatMatches(query, "partial", inPref, limit);
        }
      } else {
        const partialInPref = inPref.filter((record) =>
          this.searchNames.get(record.jis5)?.some((name) => name.includes(rest))
        );
        if (partialInPref.length > 0) {
          return this.formatMatches(query, "partial", partialInPref, limit);
        }
      }
    }

    const partialAll = prefMatch ? [] : this.records.filter((record) =>
      this.searchNames.get(record.jis5)?.some((name) => name.includes(normQuery))
    );

    if (partialAll.length > 0) {
      return this.formatMatches(query, "partial", partialAll, limit);
    }

    return {
      status: "not_found",
      query,
      hint: `No municipality matched "${query}". Try including the prefecture name or using a 5-digit JIS code.`,
    };
  }

  private matchPrefPrefix(
    normQuery: string
  ): { prefix: string; prefCode: string; rest: string } | null {
    for (const entry of this.prefPrefixes) {
      if (normQuery.startsWith(entry.prefix)) {
        return {
          prefix: entry.prefix,
          prefCode: entry.prefCode,
          rest: normQuery.slice(entry.prefix.length),
        };
      }
    }
    return null;
  }

  private stripCountyVariants(normQuery: string): string[] {
    const variants: string[] = [];
    const prefMatch = this.matchPrefPrefix(normQuery);

    if (prefMatch && prefMatch.rest.includes("郡")) {
      const m = prefMatch.rest.match(/^.+?郡(.+)$/);
      if (m && m[1]) {
        variants.push(`${prefMatch.prefix}${m[1]}`);
      }
    } else {
      const m = normQuery.match(/^.+?郡(.+)$/);
      if (m && m[1]) {
        variants.push(m[1]);
      }
    }

    return variants;
  }
}

let defaultResolver: MunicipalityResolver | null = null;

export function getMunicipalityResolver(dictPath?: string): MunicipalityResolver {
  if (dictPath) {
    return new MunicipalityResolver({ dictPath });
  }
  if (!defaultResolver) {
    defaultResolver = new MunicipalityResolver();
  }
  return defaultResolver;
}

export function resetMunicipalityResolver(): void {
  defaultResolver = null;
}
