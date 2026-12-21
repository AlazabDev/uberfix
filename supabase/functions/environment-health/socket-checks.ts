// Network handshakes only. Never read mailbox messages or write cache entries.
import type { Env, Reason } from "./checks.ts";

type Result = { status: "connected" | "failed"; reason: Reason };
const connected = (): Result => ({ status: "connected", reason: "verified" });
const failed = (reason: Reason): Result => ({ status: "failed", reason });

async function withinDeadline(task: () => Promise<Result>, close: () => void): Promise<Result> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task().catch(() => failed("network_error")).finally(close),
      new Promise<Result>(resolve => {
        timer = setTimeout(() => { close(); resolve(failed("timeout")); }, 6000);
      }),
    ]);
  } finally { if (timer !== undefined) clearTimeout(timer); }
}

export function socketChecks(env: Env) {
  return [
    {
      id: "redis-ping", keys: ["REDIS_URL"],
      run: async (): Promise<Result> => {
        let url: URL;
        try { url = new URL(env("REDIS_URL") ?? ""); } catch { return failed("invalid_configuration"); }
        if (!["redis:", "rediss:"].includes(url.protocol)) return failed("invalid_configuration");
        const port = url.port ? Number(url.port) : 6379;
        const db = url.pathname.length > 1 ? Number(url.pathname.slice(1)) : 0;
        if (!Number.isInteger(db) || db < 0 || !Number.isInteger(port) || port < 1 || port > 65535) return failed("invalid_configuration");
        let client: { close: () => void } | undefined;
        let expired = false;
        return withinDeadline(async () => {
          const { createLazyClient } = await import("https://deno.land/x/redis@v0.32.3/mod.ts");
          if (expired) return failed("timeout");
          const redis = createLazyClient({ hostname: url.hostname, port, db,
            username: url.username ? decodeURIComponent(url.username) : undefined,
            password: url.password ? decodeURIComponent(url.password) : undefined,
            tls: url.protocol === "rediss:", maxRetryCount: 0 });
          client = redis;
          return await redis.ping() === "PONG" ? connected() : failed("unexpected_response");
        }, () => { expired = true; try { client?.close(); } catch { /* Already closed */ } });
      },
    },
    {
      id: "migadu-imap-login", keys: ["MIGADU_IMAP_HOST", "MIGADU_USER", "MIGADU_PASS"],
      run: async (): Promise<Result> => {
        const host = env("MIGADU_IMAP_HOST") ?? "";
        if (!/^(?:[a-z0-9-]+\.)*migadu\.com$/i.test(host)) return failed("invalid_configuration");
        let client: { close: () => void } | undefined;
        let expired = false;
        return withinDeadline(async () => {
          const { ImapFlow } = await import("npm:imapflow@1.0.164");
          if (expired) return failed("timeout");
          const imap = new ImapFlow({
            host, port: 993, secure: true,
            auth: { user: env("MIGADU_USER")!, pass: env("MIGADU_PASS")! },
            logger: false, connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 5000,
          });
          imap.on("error", () => { /* No provider details in application logs. */ });
          client = imap;
          await imap.connect();
          return connected();
        }, () => { expired = true; try { client?.close(); } catch { /* Already closed */ } });
      },
    },
  ];
}
