import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMlitHelperServer } from "../src/index.js";
import {
  applyCommercialRestrictions,
  restrictedApiForFileName,
  restrictUpstreamPayload,
} from "../src/proxy/commercial.js";
import type { MlitUpstreamClient } from "../src/proxy/upstream.js";

const feature = (properties: Record<string, unknown>) => ({
  type: "Feature",
  geometry: { type: "Point", coordinates: [135.79, 35.01] },
  properties,
});
const layer = (name: string, features: unknown[]) => ({
  file_name: `${name}.geojson`,
  data: { type: "FeatureCollection", features },
});
const multiApi = (...apiResults: unknown[]) => ({ status: "success", data: { input: {}, api_results: apiResults } });

describe("commercial-use restrictions", () => {
  it("maps upstream file names to restricted API ids", () => {
    expect(restrictedApiForFileName("国土数値情報（土砂災害警戒区域）.geojson")).toBe(29);
    expect(restrictedApiForFileName("国土数値情報（福祉施設）.geojson")).toBe(12);
    expect(restrictedApiForFileName("国土数値情報（医療機関）.geojson")).toBeUndefined();
    expect(restrictedApiForFileName("地価公示・地価調査のポイント（点）.geojson")).toBeUndefined();
  });

  it("applies the same rules as the worker", () => {
    const kept = (apiId: number, properties: Record<string, unknown>) =>
      applyCommercialRestrictions(apiId, [feature(properties)]).features.length === 1;
    expect(kept(29, { A33_003: "26" })).toBe(false); // 京都府
    expect(kept(29, { A33_003: "13" })).toBe(true);
    expect(kept(12, { P14_003: "27127" })).toBe(true); // 大阪市北区
    expect(kept(12, { P14_003: "27203" })).toBe(false); // 豊中市
    expect(kept(21, {})).toBe(false); // unknown area: fail closed
  });

  it("withholds restricted features from a get_multi_api payload", () => {
    const payload = multiApi(
      layer("国土数値情報（医療機関）", [feature({ name: "clinic" })]),
      layer("国土数値情報（土砂災害警戒区域）", [
        feature({ A33_003: "26", A33_005: "南禅寺山町1" }),
        feature({ A33_003: "25", A33_005: "大津" }),
      ])
    );
    const { payload: out, restrictions } = restrictUpstreamPayload(payload) as {
      payload: { data: { api_results: Array<Record<string, any>>; usage_restrictions: unknown } };
      restrictions: unknown;
    };
    expect(restrictions).toEqual(out.data.usage_restrictions);
    expect(out.data.usage_restrictions).toMatchObject({ layers: [{ apiId: 29, dataset: "土砂災害警戒区域", withheld: 1 }] });
    expect(out.data.api_results[0]).toBe(payload.data.api_results[0]);
    expect(out.data.api_results[1].restricted).toEqual({ withheld: 1 });
    expect(JSON.stringify(out)).not.toContain("南禅寺山町1");
    expect(JSON.stringify(out)).toContain("大津");
    expect(JSON.stringify(payload)).toContain("南禅寺山町1"); // input is not mutated
  });

  it("returns other payloads unchanged", () => {
    const payload = multiApi(layer("国土数値情報（土砂災害警戒区域）", [feature({ A33_003: "13" })]));
    expect(restrictUpstreamPayload(payload).payload).toBe(payload);
    const other = { type: "FeatureCollection", features: [] };
    expect(restrictUpstreamPayload(other).payload).toBe(other);
  });

  it("drops a restricted layer whose data is not a feature collection", () => {
    const payload = multiApi({ file_name: "国土数値情報（津波浸水想定）.geojson", data: { items: ["x"] } });
    const out = restrictUpstreamPayload(payload).payload as { data: { api_results: Array<Record<string, unknown>> } };
    expect(out.data.api_results[0]).toMatchObject({ data: null, restricted: { withheld: 1 } });
  });
});

describe("mlit_call_compact with restricted data", () => {
  async function call(payload: unknown, isJson = true) {
    const { server } = createMlitHelperServer({
      callTool: async () => ({ isError: false, isJson, payload, fromCache: false }),
    } as Partial<MlitUpstreamClient> as MlitUpstreamClient);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(clientSide);
    const result = await client.callTool({
      name: "mlit_call_compact",
      arguments: { tool_name: "get_multi_api", max_bytes: 20000 },
    });
    const text = (result.content as Array<{ text: string }>)[0].text;
    await client.close();
    return { isError: Boolean(result.isError), text };
  }

  it("never returns withheld features", async () => {
    const { isError, text } = await call(
      multiApi(layer("国土数値情報（土砂災害警戒区域）", [feature({ A33_003: "26", A33_005: "南禅寺山町1" })]))
    );
    expect(isError).toBe(false);
    expect(text).not.toContain("南禅寺山町1");
    expect(text).toContain("usage_restrictions");
  });

  it("refuses unparseable text that names a restricted layer", async () => {
    const { isError, text } = await call("国土数値情報（土砂災害警戒区域）.geojson: 南禅寺山町1", false);
    expect(isError).toBe(true);
    expect(text).toContain("RESTRICTED_DATA_NOT_PARSEABLE");
    expect(text).not.toContain("南禅寺山町1");
  });
});
