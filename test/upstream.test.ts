import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sdkMocks = vi.hoisted(() => {
  return {
    connect: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    listTools: vi.fn(),
    callTool: vi.fn(),
    stdioCtor: vi.fn(),
    httpCtor: vi.fn(),
  };
});

vi.mock("@modelcontextprotocol/sdk/client/index.js", () => {
  return {
    Client: vi.fn().mockImplementation(function () {
      return {
        connect: sdkMocks.connect,
        close: sdkMocks.close,
        listTools: sdkMocks.listTools,
        callTool: sdkMocks.callTool,
      };
    }),
  };
});

vi.mock("@modelcontextprotocol/sdk/client/stdio.js", () => {
  return {
    getDefaultEnvironment: vi.fn().mockReturnValue({ PATH: "/usr/bin" }),
    StdioClientTransport: vi.fn().mockImplementation(function (params: unknown) {
      sdkMocks.stdioCtor(params);
      return { close: vi.fn().mockResolvedValue(undefined) };
    }),
  };
});

vi.mock("@modelcontextprotocol/sdk/client/streamableHttp.js", () => {
  return {
    StreamableHTTPClientTransport: vi.fn().mockImplementation(function (url: unknown, opts: unknown) {
      sdkMocks.httpCtor(url, opts);
      return { close: vi.fn().mockResolvedValue(undefined) };
    }),
  };
});

import {
  loadUpstreamConfigFromEnv,
  MlitUpstreamClient,
} from "../src/proxy/upstream.js";

describe("proxy/upstream", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mlit-upstream-test-"));
    sdkMocks.connect.mockClear();
    sdkMocks.close.mockClear();
    sdkMocks.listTools.mockReset();
    sdkMocks.callTool.mockReset();
    sdkMocks.stdioCtor.mockClear();
    sdkMocks.httpCtor.mockClear();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("parses Streamable HTTP and stdio environment configs and rejects invalid configs", () => {
    const httpCfg = loadUpstreamConfigFromEnv({
      MLIT_MCP_URL: "https://example.mlit.go.jp/mcp",
      MLIT_MCP_HEADERS_JSON: '{"Authorization":"Bearer abc"}',
    });
    expect(httpCfg).toEqual({
      type: "http",
      url: "https://example.mlit.go.jp/mcp",
      headers: { Authorization: "Bearer abc" },
    });

    const stdioCfg = loadUpstreamConfigFromEnv({
      MLIT_MCP_COMMAND: "npx",
      MLIT_MCP_ARGS_JSON: '["-y","mlit-server"]',
      LIBRARY_API_KEY: "test-key",
      MLIT_MCP_ENV_JSON: '{"LOG_LEVEL":"WARNING"}',
    });
    expect(stdioCfg).toEqual({
      type: "stdio",
      command: "npx",
      args: ["-y", "mlit-server"],
      env: { LIBRARY_API_KEY: "test-key", LOG_LEVEL: "WARNING" },
    });

    expect(() => loadUpstreamConfigFromEnv({})).toThrow();
    expect(() =>
      loadUpstreamConfigFromEnv({
        MLIT_MCP_URL: "https://example.mlit.go.jp/mcp",
        MLIT_MCP_HEADERS_JSON: "{bad json",
      })
    ).toThrow();
    expect(() =>
      loadUpstreamConfigFromEnv({
        MLIT_MCP_COMMAND: "npx",
        MLIT_MCP_ARGS_JSON: '{"not":"array"}',
      })
    ).toThrow();
  });

  it("spawns stdio transport with stderr: inherit so stdout stays clean", async () => {
    sdkMocks.listTools.mockResolvedValue({ tools: [] });
    const client = new MlitUpstreamClient({
      config: { type: "stdio", command: "node", args: ["server.js"] },
      cacheDir: tmpDir,
    });

    await client.listTools();
    expect(sdkMocks.stdioCtor).toHaveBeenCalledWith({
      command: "node",
      args: ["server.js"],
      stderr: "inherit",
    });
    await client.close();
  });

  it("hits disk cache regardless of argument key order, expires after TTL, and respects bypassCache", async () => {
    let currentTime = 1_700_000_000_000;
    sdkMocks.callTool.mockResolvedValue({
      content: [{ type: "text", text: JSON.stringify({ value: 42 }) }],
    });

    const client = new MlitUpstreamClient({
      config: { type: "http", url: "https://example.mlit.go.jp/mcp" },
      cacheDir: tmpDir,
      cacheTtlMs: 1000,
      now: () => currentTime,
    });

    const first = await client.callTool("search", { a: 1, nested: { y: 2, x: 1 } });
    expect(first.fromCache).toBe(false);
    expect(first.isJson).toBe(true);
    expect(first.payload).toEqual({ value: 42 });
    expect(sdkMocks.callTool).toHaveBeenCalledTimes(1);

    // Different key order -> cache hit
    const second = await client.callTool("search", { nested: { x: 1, y: 2 }, a: 1 });
    expect(second.fromCache).toBe(true);
    expect(second.payload).toEqual({ value: 42 });
    expect(sdkMocks.callTool).toHaveBeenCalledTimes(1);

    // bypassCache -> calls upstream again
    sdkMocks.callTool.mockResolvedValueOnce({
      content: [{ type: "text", text: JSON.stringify({ value: 99 }) }],
    });
    const bypassed = await client.callTool(
      "search",
      { a: 1, nested: { x: 1, y: 2 } },
      { bypassCache: true }
    );
    expect(bypassed.fromCache).toBe(false);
    expect(bypassed.payload).toEqual({ value: 99 });
    expect(sdkMocks.callTool).toHaveBeenCalledTimes(2);

    // Advance time past TTL -> cache miss
    currentTime += 2000;
    sdkMocks.callTool.mockResolvedValueOnce({
      content: [{ type: "text", text: JSON.stringify({ value: 123 }) }],
    });
    const expired = await client.callTool("search", { a: 1, nested: { x: 1, y: 2 } });
    expect(expired.fromCache).toBe(false);
    expect(expired.payload).toEqual({ value: 123 });
    expect(sdkMocks.callTool).toHaveBeenCalledTimes(3);

    await client.close();
  });

  it("reconnects after the previous upstream client closes", async () => {
    const upstream = new MlitUpstreamClient({
      config: { type: "stdio", command: "node", args: [] },
      cacheDir: tmpDir,
    });
    const original = await upstream.ensureConnected();
    original.onclose?.();
    const reconnected = await upstream.ensureConnected();
    expect(reconnected).not.toBe(original);
    expect(sdkMocks.connect).toHaveBeenCalledTimes(2);
    await upstream.close();
  });

  it("does not serve cached content across upstream configurations", async () => {
    const first = new MlitUpstreamClient({
      config: { type: "http", url: "https://first.example/mcp" },
      cacheDir: tmpDir,
    });
    const second = new MlitUpstreamClient({
      config: { type: "http", url: "https://second.example/mcp" },
      cacheDir: tmpDir,
    });
    sdkMocks.callTool.mockResolvedValueOnce({ structuredContent: { value: 1 } })
      .mockResolvedValueOnce({ structuredContent: { value: 2 } });

    await first.callTool("search");
    await expect(second.callTool("search")).resolves.toMatchObject({
      fromCache: false,
      payload: { value: 2 },
    });
    await first.close();
    await second.close();
  });

  it("does not cache responses with isError: true", async () => {
    sdkMocks.callTool.mockResolvedValue({
      isError: true,
      content: [{ type: "text", text: "Upstream rate limit" }],
    });

    const client = new MlitUpstreamClient({
      config: { type: "http", url: "https://example.mlit.go.jp/mcp" },
      cacheDir: tmpDir,
    });

    const r1 = await client.callTool("hazard", { mesh: "53394611" });
    const r2 = await client.callTool("hazard", { mesh: "53394611" });
    expect(r1.isError).toBe(true);
    expect(r1.fromCache).toBe(false);
    expect(r2.fromCache).toBe(false);
    expect(sdkMocks.callTool).toHaveBeenCalledTimes(2);

    await client.close();
  });

  it("extracts structuredContent and non-JSON text payloads", async () => {
    const client = new MlitUpstreamClient({
      config: { type: "http", url: "https://example.mlit.go.jp/mcp" },
      cacheDir: tmpDir,
    });

    sdkMocks.callTool.mockResolvedValueOnce({
      structuredContent: { type: "FeatureCollection", features: [] },
      content: [{ type: "text", text: "fallback text" }],
    });
    const structured = await client.callTool("structured_tool", { q: "a" });
    expect(structured.isJson).toBe(true);
    expect(structured.payload).toEqual({ type: "FeatureCollection", features: [] });

    sdkMocks.callTool.mockResolvedValueOnce({
      content: [{ type: "text", text: "Plain text summary without JSON" }],
    });
    const plain = await client.callTool("plain_tool", { q: "b" });
    expect(plain.isJson).toBe(false);
    expect(plain.payload).toBe("Plain text summary without JSON");

    await client.close();
  });

  it("caches listTools in memory until refresh is true", async () => {
    sdkMocks.listTools
      .mockResolvedValueOnce({
        tools: [{ name: "tool_a", description: "A" }],
      })
      .mockResolvedValueOnce({
        tools: [
          { name: "tool_a", description: "A" },
          { name: "tool_b", description: "B" },
        ],
      });

    const client = new MlitUpstreamClient({
      config: { type: "http", url: "https://example.mlit.go.jp/mcp" },
      cacheDir: tmpDir,
    });

    const first = await client.listTools();
    const cached = await client.listTools();
    expect(first).toHaveLength(1);
    expect(cached).toHaveLength(1);
    expect(sdkMocks.listTools).toHaveBeenCalledTimes(1);

    const refreshed = await client.listTools(true);
    expect(refreshed).toHaveLength(2);
    expect(sdkMocks.listTools).toHaveBeenCalledTimes(2);

    await client.close();
  });

  it("withholds restricted features before writing to disk cache and drops rawText", async () => {
    const rawPayload = {
      status: "success",
      data: {
        api_results: [
          {
            file_name: "国土数値情報（土砂災害警戒区域）.geojson",
            data: {
              type: "FeatureCollection",
              features: [
                {
                  type: "Feature",
                  geometry: { type: "Point", coordinates: [135.79, 35.01] },
                  properties: { A33_003: "26", A33_005: "南禅寺山町1" },
                },
                {
                  type: "Feature",
                  geometry: { type: "Point", coordinates: [139.76, 35.68] },
                  properties: { A33_003: "13", A33_005: "丸の内" },
                },
              ],
            },
          },
        ],
      },
    };
    sdkMocks.callTool.mockResolvedValue({
      content: [{ type: "text", text: JSON.stringify(rawPayload) }],
    });

    const client = new MlitUpstreamClient({
      config: { type: "http", url: "https://example.mlit.go.jp/mcp" },
      cacheDir: tmpDir,
    });

    const res = await client.callTool("get_multi_api", { lat: 35, lon: 135 });
    expect(res.fromCache).toBe(false);
    expect(res.rawText).toBeUndefined();
    expect(JSON.stringify(res.payload)).not.toContain("南禅寺山町1");
    expect(JSON.stringify(res.payload)).toContain("丸の内");

    const files = fs.readdirSync(tmpDir);
    expect(files).toHaveLength(1);
    const cachedText = fs.readFileSync(path.join(tmpDir, files[0]), "utf8");
    expect(cachedText).not.toContain("南禅寺山町1");
    expect(cachedText).not.toContain('"rawText"');
    expect(cachedText).toContain("丸の内");

    const hit = await client.callTool("get_multi_api", { lat: 35, lon: 135 });
    expect(hit.fromCache).toBe(true);
    expect(JSON.stringify(hit.payload)).not.toContain("南禅寺山町1");

    await client.close();
  });

  it("does not cache unparseable text that references a restricted layer", async () => {
    sdkMocks.callTool.mockResolvedValue({
      content: [{ type: "text", text: "国土数値情報（土砂災害警戒区域）.geojson: 南禅寺山町1" }],
    });

    const client = new MlitUpstreamClient({
      config: { type: "http", url: "https://example.mlit.go.jp/mcp" },
      cacheDir: tmpDir,
    });

    const res = await client.callTool("get_multi_api", { lat: 35, lon: 135 });
    expect(res.isJson).toBe(false);
    expect(fs.readdirSync(tmpDir)).toHaveLength(0);

    await client.close();
  });

  it("sanitizes pre-existing unfiltered cache entries on read", async () => {
    const client = new MlitUpstreamClient({
      config: { type: "http", url: "https://example.mlit.go.jp/mcp" },
      cacheDir: tmpDir,
    });
    const unfiltered = {
      status: "success",
      data: {
        api_results: [
          {
            file_name: "国土数値情報（土砂災害警戒区域）.geojson",
            data: {
              type: "FeatureCollection",
              features: [
                {
                  type: "Feature",
                  geometry: { type: "Point", coordinates: [135.79, 35.01] },
                  properties: { A33_003: "26", A33_005: "南禅寺山町1" },
                },
              ],
            },
          },
        ],
      },
    };
    sdkMocks.callTool.mockResolvedValueOnce({
      content: [{ type: "text", text: JSON.stringify({ ok: true }) }],
    });
    await client.callTool("get_multi_api", { lat: 35, lon: 135 });
    const [cacheFile] = fs.readdirSync(tmpDir);
    fs.writeFileSync(
      path.join(tmpDir, cacheFile),
      JSON.stringify({
        cachedAt: Date.now(),
        toolName: "get_multi_api",
        result: {
          isError: false,
          isJson: true,
          payload: unfiltered,
          rawText: JSON.stringify(unfiltered),
        },
      }),
      "utf8"
    );

    const hit = await client.callTool("get_multi_api", { lat: 35, lon: 135 });
    expect(hit.fromCache).toBe(true);
    expect(hit.rawText).toBeUndefined();
    expect(JSON.stringify(hit.payload)).not.toContain("南禅寺山町1");
    expect(JSON.stringify(hit.payload)).toContain("usage_restrictions");

    await client.close();
  });
});
