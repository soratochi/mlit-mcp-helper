import { describe, expect, it } from "vitest";
// @ts-expect-error -- plain ESM script without type declarations
import { renderHtml } from "../scripts/area-report-html.mjs";

const metric = (label: string, note: string) => ({
  target: { label, jis5: null, center: { lat: 35, lng: 139 }, mesh3: "53390000" },
  mapUrl: null,
  landPrices: [{ priceNum: 1000, priceText: "1,000(円/㎡)", yoy: "1%", use: "-", location: "-" }],
  stations: [],
  zoning: [],
  medicalCount: 0,
  pop: { p2020: 100, p2030: 90, p2050: 80, p2070: 70 },
  liquefaction: { note, topo: "-", level: 1 },
  floods: [],
  landslideCount: 0,
});

describe("area report HTML", () => {
  it("escapes labels and flags only liquefaction-prone areas", () => {
    const html: string = renderHtml(
      [metric("<script>alert(1)</script>", "液状化しにくい"), metric("B", "やや液状化しやすい")],
      { distance: 425, apis: [3], generatedAt: new Date(0) }
    );
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html.match(/⚠ 液状化/g)).toHaveLength(1);
    expect(html).toContain("2020年 = 100");
  });

  it("shows the passenger year and flags sparse municipality centers", () => {
    const sparse = {
      ...metric("春日井市", "液状化しにくい"),
      warnings: ["SPARSE_MUNICIPALITY_CENTER"],
      stations: [{ name: "勝川", operator: "JR", line: "中央線", count: 20000, countYear: 2025, count2019: 0 }],
    };
    const html: string = renderHtml([sparse, metric("B", "-")], { distance: 425, apis: [3], generatedAt: new Date(0) });
    expect(html).toContain("20,000人/日（2025年）");
    expect(html.match(/代表点の人口が少ない/g)).toHaveLength(1);
  });

  it("shows the required Reinfolib credit and attribution", () => {
    const html: string = renderHtml([metric("A", "-"), metric("B", "-")], { distance: 425, apis: [3], generatedAt: new Date(0) });
    expect(html).toContain(
      "このサービスは、国土交通省の不動産情報ライブラリのAPI機能を使用していますが、提供情報の最新性、正確性、完全性等が保証されたものではありません"
    );
    expect(html).toContain("国土交通省が作成したものではありません");
  });

  it("renders links only for http/https mapUrl values", () => {
    const html: string = renderHtml(
      [
        { ...metric("Safe", "-"), mapUrl: "https://www.reinfolib.mlit.go.jp/map?x=1" },
        { ...metric("Unsafe", "-"), mapUrl: "javascript:alert(1)" },
      ],
      { distance: 425, apis: [3], generatedAt: new Date(0) }
    );
    expect(html).toContain('<a href="https://www.reinfolib.mlit.go.jp/map?x=1"');
    expect(html).not.toContain("javascript:alert(1)");
    expect(html).toContain('<th scope="row">Unsafe');
  });
});
