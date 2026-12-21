import { describe, expect, it, vi } from "vitest";
import { checkConnection, checkRealtime } from "@/lib/systemHealth";

describe("system health", () => {
  it("only returns online on an affirmative check", async () => {
    expect(await checkConnection(async () => true)).toBe("online");
    expect(await checkConnection(async () => false)).toBe("error");
    expect(await checkConnection(async () => { throw Error("provider detail"); })).toBe("error");
  });
  it("times out rather than displaying a false success", async () => {
    expect(await checkConnection(() => new Promise(() => {}), 10)).toBe("error");
  });
  it("requires SUBSCRIBED and cleans up", async () => {
    const cleanup = vi.fn();
    expect(await checkRealtime(status => { status("SUBSCRIBED"); return cleanup; })).toBe(true);
    expect(cleanup).toHaveBeenCalledOnce();
  });
  it("handles failed and silent subscriptions and removes channels", async () => {
    for (const code of ["CHANNEL_ERROR", "TIMED_OUT", "CLOSED", "NO_ACK"]) {
      const cleanup = vi.fn();
      expect(await checkRealtime(status => { status(code); return cleanup; }, 10)).toBe(false);
      expect(cleanup).toHaveBeenCalledOnce();
    }
  });
});
