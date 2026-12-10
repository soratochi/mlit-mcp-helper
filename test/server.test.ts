import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMlitHelperServer } from "../src/index.js";
import type { MlitUpstreamClient } from "../src/proxy/upstream.js";

async function connect(upstream: Partial<MlitUpstreamClient>) {
  const { server } = createMlitHelperServer(upstream as MlitUpstreamClient);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientSide);
  return client;
}

function parse(result: Awaited<ReturnType<Client["callTool"]>>) {
  const content = result.content as Array<{ type: string; text: string }>;
  return JSON.parse(content[0].text);
}

describe("mlit_call_compact", () => {
  it("passes a truncated upstream error message back to the caller", async () => {
    const client = await connect({
      callTool: async () => ({
        isError: true,
        isJson: false,
        payload: "distance must be <= 425. " + "x".repeat(5000),
        fromCache: false,
      }),
    });
    const result = await client.callTool({
      name: "mlit_call_compact",
      arguments: { tool_name: "get_multi_api", arguments: { distance: 1000 } },
    });
    expect(result.isError).toBe(true);
    const body = parse(result);
    expect(body.error).toBe("UPSTREAM_TOOL_FAILED");
    expect(body.tool).toBe("get_multi_api");
    expect(body.message).toMatch(/^distance must be <= 425\./);
    expect(body.message.length).toBeLessThanOrEqual(1001);
  });

  it("returns compacted JSON within the byte budget", async () => {
    const client = await connect({
      callTool: async () => ({
        isError: false,
        isJson: true,
        payload: { type: "FeatureCollection", features: [] },
        fromCache: true,
      }),
    });
    const result = await client.callTool({
      name: "mlit_call_compact",
      arguments: { tool_name: "get_multi_api", max_bytes: 2000 },
    });
    expect(result.isError).toBeFalsy();
    const body = parse(result);
    expect(body.tool).toBe("get_multi_api");
    expect(body.fromCache).toBe(true);
    expect(body.spilled).toBe(false);
  });
});
