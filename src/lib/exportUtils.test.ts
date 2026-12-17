import { describe, expect, it } from "vitest";
import { neutralizeSpreadsheetFormula } from "./exportUtils";

describe("spreadsheet formula neutralization", () => {
  it.each(["=1+1", "+1", "-1", "@SUM(A1)", "  =A1", "\u0000\u001f=1", "\uFEFF\t+1"])("escapes formula input %j", value => {
    expect(neutralizeSpreadsheetFormula(value)).toBe("'" + value);
  });
  it.each(["ordinary text", "صيانة", "123", "", "a=b"])("preserves non-formula input %j", value => {
    expect(neutralizeSpreadsheetFormula(value)).toBe(value);
  });
});
