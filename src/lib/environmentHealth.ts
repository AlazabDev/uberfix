export type Status = "connected" | "failed" | "missing" | "configured" | "blocked" | "unknown";
export type HealthRow = {
  name: string; group: string; status: Status; reason: string; configured: boolean;
  checks: string[]; durationMs: number | null; httpStatus: number | null;
};
export type Scan = { checkedAt: string; variables: HealthRow[]; probeCount: number };
type Inventory = readonly { group: string; names: readonly string[] }[];

const browserKeys = [
  "VITE_APP_BASE_URL",
  "VITE_APP_URL",
  "VITE_EMAILJS_PUBLIC_KEY",
  "VITE_EMAILJS_SERVICE_ID",
  "VITE_EMAILJS_TEMPLATE_ID",
  "VITE_FACEBOOK_APP_ID",
  "VITE_FB_APP_ID",
  "VITE_GA_ID",
  "VITE_GOOGLE_MAPS_API_KEY",
  "VITE_GOOGLE_MAPS_ID",
  "VITE_GOOGLE_MAPS_IP_KEY",
  "VITE_GTM_ID",
  "VITE_ICON_URL",
  "VITE_ICON_GIF_URL",
  "VITE_MAPBOX_MAP_ID",
  "VITE_MAPBOX_STYLE_API",
  "VITE_MAPBOX_STYLE_URL",
  "VITE_MAPBOX_TOKEN",
  "VITE_NODE_ENV",
  "VITE_PUBLIC_SITE_URL",
  "VITE_SUPABASE_ANON_KEY",
  "VITE_SUPABASE_PROJECT_ID",
  "VITE_SUPABASE_PUBLISHABLE_KEY",
  "VITE_SUPABASE_URL",
  "VITE_VAPID_PUBLIC_KEY"
] as const;
const statuses = new Set<Status>(["connected", "failed", "missing", "configured", "blocked"]);
const reasons = new Set(["verified", "not_set", "not_verified", "dependency_missing", "auth_rejected", "http_error", "unexpected_response", "timeout", "network_error", "invalid_configuration"]);
const finite = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

// Show every declared server variable even when the backend is unavailable. Never render arbitrary
// response fields or a stale green status after a failed scan.
export function knownEdgeRows(raw: unknown, inventory: Inventory): Scan {
  const source = (raw && typeof raw === "object" ? raw : {}) as Partial<Scan>;
  const rows = Array.isArray(source.variables) ? source.variables : [];
  const lookup = new Map(rows.filter(row => row && typeof row === "object").map(row => [row.name, row]));
  return {
    checkedAt: typeof source.checkedAt === "string" && Number.isFinite(Date.parse(source.checkedAt)) ? source.checkedAt : "",
    probeCount: finite(source.probeCount) ?? 0,
    variables: inventory.flatMap(({ group, names }) => names.map((name): HealthRow => {
      const row = lookup.get(name);
      if (!row || !statuses.has(row.status) || !reasons.has(row.reason) ||
        typeof row.configured !== "boolean" ||
        (row.status === "connected" && (row.reason !== "verified" || !row.configured))) {
        return { name, group, status: "unknown", reason: "scan_unavailable", configured: false, checks: [], durationMs: null, httpStatus: null };
      }
      return { name, group, status: row.status, reason: row.reason, configured: row.configured,
        checks: [], durationMs: finite(row.durationMs), httpStatus: finite(row.httpStatus) };
    })),
  };
}

export function browserEnvironmentRows(env: Record<string, unknown>): HealthRow[] {
  // Only VITE_* variables exposed to this build; never send their values to an endpoint.
  const names = [...new Set([...browserKeys, ...Object.keys(env).filter(name => /^VITE_[A-Z0-9_]+$/.test(name))])].sort();
  return names.map(name => {
    const configured = typeof env[name] === "string" && String(env[name]).trim().length > 0;
    return { name, group: "واجهة Vite (بناء التطبيق)", status: configured ? "configured" : "missing",
      reason: configured ? "browser_configured" : "browser_missing", configured, checks: [], durationMs: null, httpStatus: null };
  });
}
