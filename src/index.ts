#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  buildSpatialQuery,
  DEFAULT_MAX_RADIUS_M,
  meshToBbox,
} from "./spatial/mesh.js";
import { getMunicipalityResolver } from "./spatial/resolve.js";
import {
  compactMlitResponse,
  DEFAULT_GEOMETRY_MODE,
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_ITEMS,
  type GeometryMode,
  writeSpillFile,
} from "./proxy/compact.js";
import { restrictedApiForFileName, restrictUpstreamPayload } from "./proxy/commercial.js";
import {
  MlitUpstreamClient,
  type UpstreamToolDefinition,
} from "./proxy/upstream.js";
import { PACKAGE_VERSION } from "./version.js";

const MAX_RESULT_BYTES = 64_000;
const MAX_RESULT_ITEMS = 200;
const UPSTREAM_ERROR_CHARS = 1_000;
const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function loadProjectDotEnv(): void {
  const envPath = path.join(PROJECT_ROOT, ".env");
  if (!fs.existsSync(envPath)) return;
  try {
    const raw = fs.readFileSync(envPath, "utf8").replace(/^\uFEFF/, "");
    for (const rawLine of raw.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  } catch (err) {
    console.error(
      "[mlit-mcp-helper] Failed to read .env:",
      err instanceof Error ? err.message : String(err)
    );
  }
}

function parseBoundedIntEnv(name: string, fallback: number, min: number, max: number): number {
  const parsed = Number(process.env[name]);
  return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

function getRuntimeDefaults() {
  return {
    maxBytes: parseBoundedIntEnv("MLIT_MAX_BYTES", DEFAULT_MAX_BYTES, 256, MAX_RESULT_BYTES),
    maxItems: parseBoundedIntEnv("MLIT_MAX_ITEMS", DEFAULT_MAX_ITEMS, 1, MAX_RESULT_ITEMS),
    maxRadiusM: parseBoundedIntEnv("MLIT_MAX_RADIUS_M", DEFAULT_MAX_RADIUS_M, 1, DEFAULT_MAX_RADIUS_M),
    spillDir: path.resolve(
      process.env.MLIT_SPILL_DIR || path.join(PROJECT_ROOT, ".cache/spill")
    ),
  };
}

function summarizeTool(tool: UpstreamToolDefinition, includeSchema: boolean) {
  if (includeSchema) {
    return tool;
  }

  const schema = tool.inputSchema;
  const properties =
    schema && typeof schema.properties === "object" && schema.properties !== null
      ? (schema.properties as Record<string, unknown>)
      : {};
  const required = Array.isArray(schema?.required)
    ? schema.required.filter((item): item is string => typeof item === "string")
    : [];
  const requiredSet = new Set(required);
  const optionalArgs = Object.keys(properties).filter((k) => !requiredSet.has(k));

  return {
    name: tool.name,
    ...(tool.description ? { description: tool.description } : {}),
    requiredArgs: required,
    optionalArgs,
  };
}

function spillTextToDisk(text: string, spillDir: string) {
  const rawBytes = Buffer.byteLength(text, "utf8");
  const hash = crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
  const savedFile = "mlit-spill-" + hash + ".txt";
  writeSpillFile(path.join(spillDir, savedFile), text);
  return { spilled: true, rawBytes, savedFile, preview: text.slice(0, 500) };
}

function jsonTextResult(data: unknown, isError = false) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(data),
      },
    ],
    ...(isError ? { isError: true } : {}),
  };
}

function fitsByteBudget(result: ReturnType<typeof jsonTextResult>, maxBytes: number): boolean {
  return Buffer.byteLength(JSON.stringify(result), "utf8") <= maxBytes;
}

function internalError(code: string) {
  const correlationId = crypto.randomUUID();
  console.error("[mlit-mcp-helper] " + code, { correlationId });
  return jsonTextResult({ error: code, correlationId }, true);
}

export function createMlitHelperServer(upstreamClient?: MlitUpstreamClient): {
  server: McpServer;
  upstream: MlitUpstreamClient;
} {
  const upstream = upstreamClient ?? new MlitUpstreamClient();
  const server = new McpServer({
    name: "mlit-mcp-helper",
    version: PACKAGE_VERSION,
  });

  // 1. resolve_area
  server.registerTool(
    "resolve_area",
    {
      description:
        "Resolve a Japanese municipality name, ward, alias, or 5/6-digit JIS code to its JIS code, coordinates, bounding box, and JIS mesh codes. The center is the geometric center of the municipality and can fall in mountains, water or farmland; for urban statistics, query around a station or the town hall instead.",
      inputSchema: {
        query: z.string().min(1).max(200).describe("Municipality name, ward, alias, or 5/6-digit JIS code"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe("Maximum number of candidates returned when ambiguous (default: 15)"),
      },
    },
    async ({ query, limit }) => {
      try {
        const resolver = getMunicipalityResolver();
        const result = resolver.resolve(query, { limit });
        return jsonTextResult(result);
      } catch {
        return internalError("AREA_RESOLUTION_FAILED");
      }
    }
  );

  // 2. build_spatial_query
  server.registerTool(
    "build_spatial_query",
    {
      description:
        "Build a validated bounding box, CSV bbox, approximate area (km²), and JIS X 0410 mesh codes from latitude, longitude, and search radius.",
      inputSchema: {
        lat: z.number().min(-90).max(90).describe("Center latitude (WGS84)"),
        lng: z.number().min(-180).max(180).describe("Center longitude (WGS84)"),
        radius_m: z
          .number()
          .positive()
          .optional()
          .describe("Search radius in meters (default: 1000, capped by MLIT_MAX_RADIUS_M)"),
      },
    },
    async ({ lat, lng, radius_m }) => {
      try {
        const { maxRadiusM } = getRuntimeDefaults();
        const result = buildSpatialQuery({ lat, lng }, radius_m ?? 1000, { maxRadiusM });
        return jsonTextResult(result);
      } catch (err) {
        return err instanceof RangeError ? jsonTextResult({ error: err.message }, true) : internalError("SPATIAL_QUERY_FAILED");
      }
    }
  );

  // 3. mesh_to_bbox
  server.registerTool(
    "mesh_to_bbox",
    {
      description:
        "Convert a 4-, 6-, or 8-digit JIS X 0410 regional mesh code into its WGS84 bounding box and center coordinates.",
      inputSchema: {
        mesh_code: z.string().min(4).max(8).describe("4-, 6-, or 8-digit JIS regional mesh code"),
      },
    },
    async ({ mesh_code }) => {
      try {
        const result = meshToBbox(mesh_code);
        return jsonTextResult(result);
      } catch (err) {
        return err instanceof RangeError ? jsonTextResult({ error: err.message }, true) : internalError("MESH_CONVERSION_FAILED");
      }
    }
  );

  // 4. mlit_list_tools
  server.registerTool(
    "mlit_list_tools",
    {
      description:
        "List available tools on the upstream MLIT Geospatial MCP Server (compact argument summary by default).",
      inputSchema: {
        refresh: z
          .boolean()
          .optional()
          .describe("Force refresh of cached upstream tool list (default: false)"),
        include_schema: z
          .boolean()
          .optional()
          .describe("Include full JSON Schema for every tool (default: false)"),
      },
    },
    async ({ refresh, include_schema }) => {
      try {
        const tools = await upstream.listTools(Boolean(refresh));
        const includeFull = Boolean(include_schema);
        return jsonTextResult({
          count: tools.length,
          includeSchema: includeFull,
          tools: tools.map((t) => summarizeTool(t, includeFull)),
        });
      } catch {
        return internalError("UPSTREAM_LIST_FAILED");
      }
    }
  );

  // 5. mlit_call_compact
  server.registerTool(
    "mlit_call_compact",
    {
      description:
        "Invoke an upstream MLIT Geospatial MCP tool with caching, GeoJSON geometry compaction, item trimming, and spill-to-disk protection. " +
        "Features from areas whose data may not be used commercially are withheld; a layer marked `restricted` means data was not returned, not that nothing is there.",
      inputSchema: {
        tool_name: z.string().min(1).max(128).describe("Upstream MLIT MCP tool name"),
        arguments: z
          .record(z.string(), z.unknown())
          .optional()
          .describe("Arguments object passed to the upstream tool"),
        geometry_mode: z
          .enum(["none", "centroid", "bbox", "rounded"])
          .optional()
          .describe('GeoJSON geometry compaction mode (default: "centroid")'),
        max_items: z
          .number()
          .int()
          .min(1)
          .max(MAX_RESULT_ITEMS)
          .optional()
          .describe("Maximum items/features to return (default: MLIT_MAX_ITEMS or 20)"),
        max_bytes: z
          .number()
          .int()
          .min(256)
          .max(MAX_RESULT_BYTES)
          .optional()
          .describe("Maximum UTF-8 response bytes before spilling to disk (default: MLIT_MAX_BYTES or 12000)"),
        bypass_cache: z
          .boolean()
          .optional()
          .describe("Bypass local upstream response cache (default: false)"),
      },
    },
    async ({ tool_name, arguments: toolArgs, geometry_mode, max_items, max_bytes, bypass_cache }) => {
      try {
        const defaults = getRuntimeDefaults();
        const effectiveMaxBytes = max_bytes ?? defaults.maxBytes;
        const effectiveMaxItems = max_items ?? defaults.maxItems;
        const effectiveGeometryMode: GeometryMode = geometry_mode ?? DEFAULT_GEOMETRY_MODE;

        const upstreamResult = await upstream.callTool(tool_name, toolArgs ?? {}, {
          bypassCache: Boolean(bypass_cache),
        });

        if (upstreamResult.isError) {
          // The upstream is a local, trusted process; its message tells the caller how to fix the arguments.
          const raw = typeof upstreamResult.payload === "string"
            ? upstreamResult.payload
            : JSON.stringify(upstreamResult.payload) ?? "";
          const message = raw.length > UPSTREAM_ERROR_CHARS ? raw.slice(0, UPSTREAM_ERROR_CHARS) + "…" : raw;
          return jsonTextResult({ error: "UPSTREAM_TOOL_FAILED", tool: tool_name, message }, true);
        }

        const metadata = { tool: tool_name, fromCache: upstreamResult.fromCache };
        if (upstreamResult.isJson) {
          const options = {
            geometryMode: effectiveGeometryMode,
            maxItems: effectiveMaxItems,
            maxBytes: effectiveMaxBytes,
            spillDir: defaults.spillDir,
          };
          // Withhold data that may not be used commercially before anything is returned or spilled.
          const payload = restrictUpstreamPayload(upstreamResult.payload).payload;
          let compacted = compactMlitResponse(payload, options);
          if (!compacted.spilled) {
            const result = jsonTextResult({ ...metadata, ...compacted });
            if (fitsByteBudget(result, effectiveMaxBytes)) return result;
            compacted = compactMlitResponse(payload, { ...options, forceSpill: true });
          }
          if (compacted.spilled) {
            const spill = {
              spilled: true,
              rawBytes: compacted.rawBytes,
              savedFile: path.basename(compacted.savedPath),
            };
            const result = jsonTextResult({ ...metadata, ...spill, summary: compacted.summary });
            return fitsByteBudget(result, effectiveMaxBytes) ? result : jsonTextResult(spill);
          }
        }

        const text = String(upstreamResult.payload ?? "");
        if ([...text.matchAll(/([^"\s]+)\.geojson/g)].some((m) => restrictedApiForFileName(m[1]) !== undefined)) {
          // Restricted layers can only be filtered in a JSON payload; fail closed otherwise.
          return jsonTextResult({ ...metadata, error: "RESTRICTED_DATA_NOT_PARSEABLE" }, true);
        }
        const bytes = Buffer.byteLength(text, "utf8");
        if (bytes <= effectiveMaxBytes) {
          const result = jsonTextResult({ ...metadata, spilled: false, bytes, text });
          if (fitsByteBudget(result, effectiveMaxBytes)) return result;
        }

        const { preview, ...spill } = spillTextToDisk(text, defaults.spillDir);
        const result = jsonTextResult({ ...metadata, ...spill, preview });
        return fitsByteBudget(result, effectiveMaxBytes) ? result : jsonTextResult(spill);
      } catch {
        return internalError("UPSTREAM_QUERY_FAILED");
      }
    }
  );

  return { server, upstream };
}

async function main(): Promise<void> {
  loadProjectDotEnv();
  const { server, upstream } = createMlitHelperServer();
  const transport = new StdioServerTransport();

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      await server.close();
    } catch {
      console.error("[mlit-mcp-helper] Error closing MCP transport");
      process.exitCode = 1;
    } finally {
      await upstream.close();
    }
  };

  process.once("SIGINT", () => { void shutdown(); });
  process.once("SIGTERM", () => { void shutdown(); });
  process.stdin.once("end", () => { void shutdown(); });
  await server.connect(transport);
  console.error("[mlit-mcp-helper] MCP stdio server started.");
}

function isEntryPoint(): boolean {
  if (!process.argv[1]) return false;
  // npm links bin commands through symlinks (node_modules/.bin), so compare real paths.
  const real = (p: string) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  };
  return real(process.argv[1]) === real(fileURLToPath(import.meta.url));
}

if (isEntryPoint()) {
  main().catch(() => {
    console.error("[mlit-mcp-helper] Fatal error starting the stdio server");
    process.exit(1);
  });
}
