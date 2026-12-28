import { PACKAGE_VERSION } from "../version.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { containsRestrictedLayerText, restrictUpstreamPayload } from "./commercial.js";
import { writeManagedFile } from "./storage.js";

export type UpstreamTransportConfig =
  | {
      type: "http";
      url: string;
      headers?: Record<string, string>;
    }
  | {
      type: "stdio";
      command: string;
      args: string[];
      env?: Record<string, string>;
    };

export interface UpstreamClientOptions {
  config?: UpstreamTransportConfig;
  cacheDir?: string;
  cacheTtlMs?: number;
  now?: () => number;
  clientInfo?: { name: string; version: string };
}

export interface UpstreamToolDefinition {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface CallToolOptions {
  bypassCache?: boolean;
}

export interface UpstreamCallResult {
  isError: boolean;
  isJson: boolean;
  payload: unknown;
  rawText?: string;
  fromCache: boolean;
}

interface DiskCacheEntry {
  cachedAt: number;
  toolName: string;
  result: {
    isError: boolean;
    isJson: boolean;
    payload: unknown;
    rawText?: string;
  };
}

export const DEFAULT_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const DEFAULT_CACHE_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../.cache/upstream"
);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Recursively canonicalize an object's keys for deterministic JSON serialization.
 */
export function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (isPlainObject(value)) {
    const sorted: Record<string, unknown> = Object.create(null);
    for (const key of Object.keys(value).sort()) {
      const v = value[key];
      if (v !== undefined) {
        sorted[key] = canonicalizeValue(v);
      }
    }
    return sorted;
  }
  return value;
}

export function computeArgsHash(toolName: string, args: Record<string, unknown>): string {
  const canonical = JSON.stringify({
    tool: toolName,
    args: canonicalizeValue(args),
  });
  return crypto.createHash("sha256").update(canonical).digest("hex").slice(0, 24);
}

/**
 * Load upstream MLIT MCP connection configuration from environment variables.
 * Supports either Streamable HTTP (MLIT_MCP_URL + optional MLIT_MCP_HEADERS_JSON)
 * or stdio (MLIT_MCP_COMMAND + optional MLIT_MCP_ARGS_JSON).
 */
export function loadUpstreamConfigFromEnv(
  env: Record<string, string | undefined> = process.env
): UpstreamTransportConfig {
  const url = env.MLIT_MCP_URL?.trim();
  const command = env.MLIT_MCP_COMMAND?.trim();

  if (url) {
    let headers: Record<string, string> | undefined;
    if (env.MLIT_MCP_HEADERS_JSON && env.MLIT_MCP_HEADERS_JSON.trim().length > 0) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(env.MLIT_MCP_HEADERS_JSON);
      } catch (err) {
        throw new Error(
          `Invalid JSON in MLIT_MCP_HEADERS_JSON: ${err instanceof Error ? err.message : String(err)}`
        );
      }
      if (!isPlainObject(parsed)) {
        throw new Error("MLIT_MCP_HEADERS_JSON must be a JSON object of string header values");
      }
      headers = Object.create(null) as Record<string, string>;
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v !== "string") {
          throw new Error(`MLIT_MCP_HEADERS_JSON["${k}"] must be a string`);
        }
        headers[k] = v;
      }
    }
    return {
      type: "http",
      url,
      ...(headers ? { headers } : {}),
    };
  }

  if (command) {
    let args: string[] = [];
    if (env.MLIT_MCP_ARGS_JSON && env.MLIT_MCP_ARGS_JSON.trim().length > 0) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(env.MLIT_MCP_ARGS_JSON);
      } catch (err) {
        throw new Error(
          `Invalid JSON in MLIT_MCP_ARGS_JSON: ${err instanceof Error ? err.message : String(err)}`
        );
      }
      if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) {
        throw new Error("MLIT_MCP_ARGS_JSON must be a JSON array of strings");
      }
      args = parsed;
    }

    const childEnv: Record<string, string> = Object.create(null);
    for (const key of ["LIBRARY_API_KEY", "PYTHONUNBUFFERED", "LOG_LEVEL"]) {
      const val = env[key];
      if (typeof val === "string" && val.length > 0) {
        childEnv[key] = val;
      }
    }

    if (env.MLIT_MCP_ENV_JSON && env.MLIT_MCP_ENV_JSON.trim().length > 0) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(env.MLIT_MCP_ENV_JSON);
      } catch (err) {
        throw new Error(
          `Invalid JSON in MLIT_MCP_ENV_JSON: ${err instanceof Error ? err.message : String(err)}`
        );
      }
      if (!isPlainObject(parsed)) {
        throw new Error("MLIT_MCP_ENV_JSON must be a JSON object of string values");
      }
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v !== "string") {
          throw new Error(`MLIT_MCP_ENV_JSON["${k}"] must be a string`);
        }
        childEnv[k] = v;
      }
    }

    return {
      type: "stdio",
      command,
      args,
      ...(Object.keys(childEnv).length > 0 ? { env: childEnv } : {}),
    };
  }

  throw new Error(
    "Upstream MLIT MCP server is not configured. Set either MLIT_MCP_URL (Streamable HTTP) or MLIT_MCP_COMMAND (stdio)."
  );
}

interface RawMcpCallToolResponse {
  isError?: boolean;
  structuredContent?: unknown;
  content?: Array<{ type?: string; text?: string; [key: string]: unknown }>;
}

function extractPayload(response: RawMcpCallToolResponse): {
  isError: boolean;
  isJson: boolean;
  payload: unknown;
  rawText?: string;
} {
  const isError = Boolean(response.isError);

  if (response.structuredContent !== undefined) {
    return {
      isError,
      isJson: true,
      payload: response.structuredContent,
    };
  }

  const content = Array.isArray(response.content) ? response.content : [];
  const textParts = content
    .filter((block) => block && block.type === "text" && typeof block.text === "string")
    .map((block) => block.text as string);

  if (textParts.length === 0) {
    if (content.length > 0) {
      return {
        isError,
        isJson: true,
        payload: content,
      };
    }
    return {
      isError,
      isJson: false,
      payload: "",
      rawText: "",
    };
  }

  const combinedText = textParts.join("\n");
  const trimmed = combinedText.trim();

  if (trimmed.length > 0) {
    try {
      const parsed = JSON.parse(trimmed);
      return {
        isError,
        isJson: true,
        payload: parsed,
        rawText: combinedText,
      };
    } catch {
      // Not valid JSON; return as plain text
    }
  }

  return {
    isError,
    isJson: false,
    payload: combinedText,
    rawText: combinedText,
  };
}

export class MlitUpstreamClient {
  private config?: UpstreamTransportConfig;
  private readonly cacheDir: string;
  private readonly cacheTtlMs: number;
  private readonly now: () => number;
  private readonly clientInfo: { name: string; version: string };

  private client: Client | null = null;
  private connectPromise: Promise<Client> | null = null;
  private toolsCache: UpstreamToolDefinition[] | null = null;

  constructor(options: UpstreamClientOptions = {}) {
    this.config = options.config;
    this.cacheDir = path.resolve(options.cacheDir ?? DEFAULT_CACHE_DIR);
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.now = options.now ?? (() => Date.now());
    this.clientInfo = options.clientInfo ?? {
      name: "mlit-mcp-helper",
      version: PACKAGE_VERSION,
    };
  }

  private upstreamConfig(): UpstreamTransportConfig {
    return this.config ??= loadUpstreamConfigFromEnv();
  }

  private clearConnection(client: Client): boolean {
    if (this.client !== client) return false;
    this.client = null;
    this.connectPromise = null;
    this.toolsCache = null;
    return true;
  }

  public async ensureConnected(): Promise<Client> {
    if (this.connectPromise) return this.connectPromise;

    const config = this.upstreamConfig();
    const client = new Client(this.clientInfo, { capabilities: {} });
    let transport: Transport;
    if (config.type === "http") {
      transport = new StreamableHTTPClientTransport(
        new URL(config.url),
        config.headers ? { requestInit: { headers: config.headers } } : undefined
      );
    } else {
      transport = new StdioClientTransport({
        command: config.command,
        args: config.args,
        stderr: "inherit",
        ...(config.env ? { env: { ...getDefaultEnvironment(), ...config.env } } : {}),
      });
    }

    this.client = client;
    client.onclose = () => { this.clearConnection(client); };
    this.connectPromise = Promise.resolve().then(() => this.connect(client, transport));
    return this.connectPromise;
  }

  private async connect(client: Client, transport: Transport): Promise<Client> {
    try {
      if (this.client !== client) throw new Error("Upstream connection closed before initialization");
      await client.connect(transport);
      if (this.client !== client) throw new Error("Upstream connection closed during initialization");
      return client;
    } catch (err) {
      if (this.clearConnection(client)) {
        await transport.close().catch(() => {});
      }
      throw err;
    }
  }

  public async listTools(refresh = false): Promise<UpstreamToolDefinition[]> {
    if (!refresh && this.toolsCache !== null) {
      return this.toolsCache;
    }

    const client = await this.ensureConnected();
    const response = await client.listTools();
    const tools: UpstreamToolDefinition[] = (response.tools ?? []).map((t) => ({
      name: t.name,
      ...(t.description !== undefined ? { description: t.description } : {}),
      ...(t.inputSchema !== undefined
        ? { inputSchema: t.inputSchema as Record<string, unknown> }
        : {}),
    }));

    if (this.client === client) this.toolsCache = tools;
    return tools;
  }

  private cacheFilePath(toolName: string, args: Record<string, unknown>): string {
    const config = JSON.stringify(canonicalizeValue(this.upstreamConfig()));
    const hash = crypto.createHash("sha256")
      .update(config).update("\0").update(computeArgsHash(toolName, args)).digest("hex");
    return path.join(this.cacheDir, "mlit-cache-" + hash + ".json");
  }

  private sanitizeResult(result: DiskCacheEntry["result"]): DiskCacheEntry["result"] {
    if (result.isError || !result.isJson) return result;
    const { payload, restrictions } = restrictUpstreamPayload(result.payload);
    if (!restrictions) return result;
    // Drop rawText so withheld features are never persisted to or returned from cache.
    const { rawText: _droppedRawText, ...rest } = result;
    return { ...rest, payload };
  }

  private readCache(filePath: string): DiskCacheEntry | null {
    try {
      const stat = fs.lstatSync(filePath, { throwIfNoEntry: false });
      if (!stat?.isFile() || stat.size > 16 * 1024 * 1024) return null;
      const raw = fs.readFileSync(filePath, "utf8");
      const entry = JSON.parse(raw) as DiskCacheEntry;
      if (typeof entry.cachedAt !== "number" || !entry.result) {
        return null;
      }
      if (this.now() - entry.cachedAt > this.cacheTtlMs) {
        return null;
      }
      return { ...entry, result: this.sanitizeResult(entry.result) };
    } catch {
      return null;
    }
  }

  private writeCache(filePath: string, toolName: string, result: DiskCacheEntry["result"]): void {
    try {
      const now = this.now();
      const entry: DiskCacheEntry = { cachedAt: now, toolName, result };
      writeManagedFile(filePath, JSON.stringify(entry), /^mlit-cache-[a-f0-9]{64}\.json$/, this.cacheTtlMs, now);
    } catch {
      console.error("[mlit-mcp-helper] Failed to write upstream cache");
    }
  }

  public async callTool(
    toolName: string,
    args: Record<string, unknown> = {},
    options: CallToolOptions = {}
  ): Promise<UpstreamCallResult> {
    const bypassCache = Boolean(options.bypassCache);
    const cacheFile = this.cacheFilePath(toolName, args);

    if (!bypassCache) {
      const cached = this.readCache(cacheFile);
      if (cached) {
        return {
          ...cached.result,
          fromCache: true,
        };
      }
    }

    const client = await this.ensureConnected();
    const rawResponse = (await client.callTool({
      name: toolName,
      arguments: args,
    })) as RawMcpCallToolResponse;

    const extracted = this.sanitizeResult(extractPayload(rawResponse));

    // Never cache error responses or unparseable text referencing restricted layers
    const hasRestrictedText =
      !extracted.isJson && containsRestrictedLayerText(String(extracted.payload ?? ""));
    if (!extracted.isError && !hasRestrictedText) {
      this.writeCache(cacheFile, toolName, extracted);
    }

    return {
      ...extracted,
      fromCache: false,
    };
  }

  public async close(): Promise<void> {
    const client = this.client;
    if (!client) return;
    this.clearConnection(client);
    try {
      await client.close();
    } catch {
      console.error("[mlit-mcp-helper] Error closing upstream client");
    }
  }
}
