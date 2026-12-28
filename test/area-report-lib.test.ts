import { describe, expect, it } from "vitest";
// @ts-expect-error -- plain ESM script without type declarations
import { defaultTargetYear, landslideLabel, latestPassengerCount, safeHttpUrl } from "../scripts/area-report-lib.mjs";

describe("area report helpers", () => {
  it("defaults to the current year from April 1 JST", () => {
    expect(defaultTargetYear(new Date("2026-03-31T14:59:00Z"))).toBe(2025);
    expect(defaultTargetYear(new Date("2026-03-31T15:00:00Z"))).toBe(2026);
    expect(defaultTargetYear(new Date("2026-12-31T15:00:00Z"))).toBe(2026);
  });

  it("reads the newest year with a positive passenger count", () => {
    expect(latestPassengerCount({
      "2019_passenger_count": 129524,
      "2024_passenger_count": 117716,
      "2025_passenger_count": 121000,
      "2026_passenger_count": 0,
    })).toEqual({ year: 2025, count: 121000 });
    expect(latestPassengerCount({})).toEqual({ year: null, count: null });
  });

  it("never shows withheld landslide data as none found", () => {
    expect(landslideLabel(0, false)).toBe("なし");
    expect(landslideLabel(0, false, "該当なし")).toBe("該当なし");
    expect(landslideLabel(2, false)).toBe("2件");
    expect(landslideLabel(0, true)).toBe("対象外（商用利用不可の地域）");
    expect(landslideLabel(1, true)).toContain("一部は商用利用不可");
  });

  it("allows only http and https URLs", () => {
    expect(safeHttpUrl("https://www.reinfolib.mlit.go.jp/map")).toBe("https://www.reinfolib.mlit.go.jp/map");
    expect(safeHttpUrl("http://example.com/a")).toBe("http://example.com/a");
    expect(safeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(safeHttpUrl("ftp://example.com/file")).toBeNull();
    expect(safeHttpUrl("not a url")).toBeNull();
    expect(safeHttpUrl(null)).toBeNull();
  });
});
