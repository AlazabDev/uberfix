import { describe, expect, it } from "vitest";
import { browserEnvironmentRows, knownEdgeRows } from "@/lib/environmentHealth";

const inventory = [{ group: "Server", names: ["SECRET_A", "SECRET_B"] }];
describe("environment status", () => {
  it("shows unknown instead of missing/green when no backend result exists", () => {
    expect(knownEdgeRows(null, inventory).variables.map(row => row.status)).toEqual(["unknown", "unknown"]);
  });
  it("accepts a verified connection and excludes unlisted names and payloads", () => {
    const result = knownEdgeRows({ variables: [
      { name: "SECRET_A", configured: true, status: "connected", reason: "verified", durationMs: 3, httpStatus: 200, value: "secret-value" },
      { name: "SECRET_B", configured: true, status: "connected", reason: "not_verified" },
      { name: "INJECTED", status: "connected", reason: "verified" },
    ] }, inventory);
    expect(result.variables.map(row => row.status)).toEqual(["connected", "unknown"]);
    expect(JSON.stringify(result)).not.toMatch(/secret-value|INJECTED/);
  });
  it("only reports presence for browser variables and never exposes values", () => {
    const result = browserEnvironmentRows({ VITE_NEW_VARIABLE: "test-value", SECRET: "hidden" });
    expect(result.find(row => row.name === "VITE_NEW_VARIABLE")?.status).toBe("configured");
    expect(result.find(row => row.name === "VITE_SUPABASE_URL")?.status).toBe("missing");
    expect(JSON.stringify(result)).not.toMatch(/test-value|hidden|"SECRET"/);
  });
});
