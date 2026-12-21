import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { scanEnvironment, type ScanResult } from "./checks.ts";
import { socketChecks } from "./socket-checks.ts";

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers });

// Only cache status records (not credentials) briefly to coalesce double-clicks.
// Every request, including a cache hit, must pass the role check first.
let cached: { expires: number; result: ScanResult } | null = null;
let running: Promise<ScanResult> | null = null;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  try {
    const token = req.headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!token) return json({ error: "unauthorized" }, 401);
    const env = (name: string) => Deno.env.get(name);
    const url = env("SUPABASE_URL"), anon = env("SUPABASE_ANON_KEY"), service = env("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !anon || !service) return json({ error: "auth_unavailable" }, 503);

    // Match the existing WhatsApp conversions function: authenticate a real user,
    // then check the authoritative user_roles table, never client-provided roles.
    const caller = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: auth, error: authError } = await caller.auth.getUser(token);
    if (authError || !auth.user || auth.user.is_anonymous) return json({ error: "unauthorized" }, 401);

    const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: roles, error: roleError } = await admin.from("user_roles").select("role").eq("user_id", auth.user.id);
    if (roleError) return json({ error: "role_unavailable" }, 503);
    if (!(roles ?? []).some((row: { role: string }) => row.role === "owner" || row.role === "admin")) {
      return json({ error: "forbidden" }, 403);
    }
    // An authenticated, read-only health check for ProductionMonitor; never launch provider probes.
    const body: unknown = await req.json().catch(() => null);
    if (body && typeof body === "object" && "mode" in body && body.mode === "ping") {
      return json({ ok: true, service: "environment-health", checkedAt: new Date().toISOString() });
    }
    if (cached && cached.expires > Date.now()) return json(cached.result);
    if (!running) {
      // These three exact variables were used successfully during authentication and DB access above.
      running = scanEnvironment(env, fetch, [{
        id: "supabase-auth-database",
        keys: ["SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY"],
        run: async () => ({ status: "connected", reason: "verified" }),
      }, ...socketChecks(env)]).then(result => {
        cached = { result, expires: Date.now() + 15000 };
        return result;
      }).finally(() => { running = null; });
    }
    return json(await running);
  } catch {
    // Do not serialize/log runtime errors: URLs or credentials can appear in them.
    return json({ error: "scan_unavailable" }, 503);
  }
});
