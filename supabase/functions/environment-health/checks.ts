import { INVENTORY } from "./inventory.ts";

export type Env = (name: string) => string | undefined;
type Fetcher = typeof fetch;
type JsonShape = Record<string, unknown>;
export type HealthStatus = "connected" | "failed" | "missing" | "configured" | "blocked";
export type Reason = "verified" | "not_set" | "not_verified" | "dependency_missing" |
  "auth_rejected" | "http_error" | "unexpected_response" | "timeout" | "network_error" | "invalid_configuration";
type Outcome = { status: "connected" | "failed"; reason: Reason; httpStatus?: number };
type Probe = { id: string; keys: readonly string[]; run: (env: Env, request: Fetcher) => Promise<Outcome> };
type ProbeResult = Outcome & { id: string; durationMs: number };
export type HealthRow = {
  name: string; group: string; status: HealthStatus; reason: Reason;
  configured: boolean; checks: string[]; durationMs: number | null; httpStatus: number | null;
};
export type ScanResult = { checkedAt: string; variables: HealthRow[]; probeCount: number };

const ok = (): Outcome => ({ status: "connected", reason: "verified" });
const fail = (reason: Reason, httpStatus?: number): Outcome => ({ status: "failed", reason, ...(httpStatus === undefined ? {} : { httpStatus }) });
const value = (env: Env, name: string) => env(name) ?? "";
const exists = (env: Env, name: string) => value(env, name).trim().length > 0;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const basic = (user: string, password: string) => {
  const bytes = new TextEncoder().encode(user + ":" + password);
  return { Authorization: "Basic " + btoa(Array.from(bytes, b => String.fromCharCode(b)).join("")) };
};
const dataArray = (body: JsonShape) => Array.isArray(body.data);

// Never return provider bodies, headers, URLs, credentials or exception messages.
async function readJson(
  request: Fetcher, url: string | URL, init: RequestInit,
  valid: (body: JsonShape) => boolean,
): Promise<Outcome> {
  try {
    const requestHeaders = new Headers(init.headers);
    requestHeaders.set("Accept", "application/json");
    const response = await request(url, {
      ...init, redirect: "error", signal: AbortSignal.timeout(6000),
      headers: requestHeaders,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return fail([401, 403].includes(response.status) ? "auth_rejected" : "http_error", response.status);
    }
    const body: unknown = await response.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body) || !valid(body as JsonShape)) {
      return fail("unexpected_response", response.status);
    }
    return { ...ok(), httpStatus: response.status };
  } catch (error) {
    return fail(error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name) ? "timeout" : "network_error");
  }
}

function keyProbe(id: string, key: string, url: string, headers: (key: string) => Record<string,string>, valid: (body: JsonShape) => boolean): Probe {
  return { id, keys: [key], run: (env, request) => readJson(request, url, { headers: headers(value(env,key)) }, valid) };
}

function graphProbe(id: string, resourceKey: string): Probe {
  return { id, keys: ["WHATSAPP_ACCESS_TOKEN", resourceKey], run: (env, request) => {
    const resource = value(env, resourceKey);
    if (!/^\d+$/.test(resource)) return Promise.resolve(fail("invalid_configuration"));
    return readJson(request, `https://graph.facebook.com/v27.0/${resource}?fields=id`,
      { headers: bearer(value(env, "WHATSAPP_ACCESS_TOKEN")) }, body => body.id === resource);
  }};
}

function mapboxProbe(key: string): Probe {
  return { id: key.toLowerCase(), keys: [key], run: (env, request) => {
    const url = new URL("https://api.mapbox.com/tokens/v2");
    url.searchParams.set("access_token", value(env,key));
    return readJson(request, url, {}, body => body.code === "TokenValid");
  }};
}

function azureProbe(id: string, endpointKey: string, apiKey: string): Probe {
  return { id, keys: [endpointKey, apiKey], run: (env, request) => {
    // Same endpoint normalization as the existing Azure client; restrict credential destinations.
    const normalized = value(env, endpointKey).replace(/\/+$/, "").replace(/\/(responses|chat\/completions|embeddings|completions)$/i, "");
    let url: URL;
    try { url = new URL(normalized); } catch { return Promise.resolve(fail("invalid_configuration")); }
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash ||
      ![".openai.azure.com", ".services.ai.azure.com", ".cognitiveservices.azure.com"].some(suffix => url.hostname.endsWith(suffix))) {
      return Promise.resolve(fail("invalid_configuration"));
    }
    const v1 = /\/openai\/v1$/i.test(url.pathname);
    if (v1) url.pathname += "/models";
    else {
      url.pathname = url.pathname.replace(/\/?openai(\/v\d+)?$/i, "").replace(/\/$/, "") + "/openai/models";
      url.searchParams.set("api-version", value(env,"AZURE_OPENAI_API_VERSION") || "2024-10-21");
    }
    return readJson(request, url, { headers: { "api-key": value(env,apiKey) } }, dataArray);
  }};
}

function etaProbe(production: boolean): Probe {
  const suffix = production ? "_PROD" : "";
  const client = "ETA_CLIENT_ID" + suffix, secret = "ETA_CLIENT_SECRET" + suffix;
  return { id: production ? "eta-production" : "eta-preproduction", keys: [client, secret],
    run: (env, request) => readJson(request, production ? "https://id.eta.gov.eg/connect/token" : "https://id.preprod.eta.gov.eg/connect/token", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: value(env,client), client_secret: value(env,secret), scope: "InvoicingAPI" }),
    }, body => typeof body.access_token === "string" && body.access_token.length > 0) };
}

function twilioProbe(id: string, userKey: string, secretKey: string): Probe {
  return { id, keys: [...new Set(["TWILIO_ACCOUNT_SID", userKey, secretKey])], run: (env, request) => {
    const sid = value(env,"TWILIO_ACCOUNT_SID");
    if (!/^AC[0-9a-fA-F]{32}$/.test(sid)) return Promise.resolve(fail("invalid_configuration"));
    return readJson(request, `https://api.twilio.com/2010-04-01/Accounts/${sid}.json`,
      { headers: basic(value(env,userKey), value(env,secretKey)) }, body => body.sid === sid);
  }};
}

export const PROBES: readonly Probe[] = [
  graphProbe("whatsapp-phone", "WHATSAPP_PHONE_NUMBER_ID"),
  graphProbe("whatsapp-business", "WHATSAPP_BUSINESS_ACCOUNT_ID"),
  keyProbe("meta-token", "META_TOKEN", "https://graph.facebook.com/v27.0/me?fields=id", bearer, body => typeof body.id === "string"),
  keyProbe("openai", "OPENAI_API_KEY", "https://api.openai.com/v1/models", bearer, dataArray),
  keyProbe("deepseek", "DEEPSEEK_API_KEY", "https://api.deepseek.com/models", bearer, dataArray),
  keyProbe("elevenlabs", "ELEVENLABS_API_KEY", "https://api.elevenlabs.io/v1/user", key => ({"xi-api-key": key}), body => typeof body.user_id === "string"),
  keyProbe("gemini", "GEMINI_API_KEY", "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", key => ({"x-goog-api-key":key}), body => Array.isArray(body.models)),
  keyProbe("resend", "RESEND_API_KEY", "https://api.resend.com/domains", bearer, dataArray),
  keyProbe("resend-invoice", "RESEND_INV_API_KEY", "https://api.resend.com/domains", bearer, dataArray),
  keyProbe("jotform", "JOTFORM_API_KEY", "https://api.jotform.com/user", key => ({APIKEY:key}), body => body.responseCode === 200 && typeof body.content === "object"),
  mapboxProbe("MAPBOX_TOKEN"), mapboxProbe("MAPBOX_PUBLIC_TOKEN"), mapboxProbe("VITE_MAPBOX_TOKEN"),
  azureProbe("azure-model", "AZ_MODEL_ENDPOINT", "AZ_MODEL_API_KEY"),
  azureProbe("azure-openai", "AZURE_OPENAI_ENDPOINT", "AZURE_OPENAI_API_KEY"),
  { id: "azure-identity", keys: ["AZ_TENANT_ID", "AZ_CLIENT_ID", "AZ_CLIENT_SECRET"], run: (env, request) => {
    const tenant = value(env,"AZ_TENANT_ID");
    if (!/^[a-zA-Z0-9.-]+$/.test(tenant)) return Promise.resolve(fail("invalid_configuration"));
    return readJson(request, `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: value(env,"AZ_CLIENT_ID"),
        client_secret: value(env,"AZ_CLIENT_SECRET"), scope: "https://ai.azure.com/.default" }),
    }, body => typeof body.access_token === "string" && body.access_token.length > 0);
  }},
  etaProbe(false), etaProbe(true),
  twilioProbe("twilio-auth", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN"),
  twilioProbe("twilio-api-key", "TWILIO_API_KEY", "TWILIO_API_SECRET"),
  { id: "cloudinary", keys: ["CLOUDINARY_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET"], run: (env, request) => {
    const name = value(env,"CLOUDINARY_NAME");
    if (!/^[a-zA-Z0-9_-]+$/.test(name)) return Promise.resolve(fail("invalid_configuration"));
    return readJson(request, `https://api.cloudinary.com/v1_1/${name}/ping`,
      { headers: basic(value(env,"CLOUDINARY_API_KEY"),value(env,"CLOUDINARY_API_SECRET")) }, body => body.status === "ok");
  }},
];

/** Additional service checks are accepted only from trusted server code, never request input. */
type ExtraCheck = { id: string; keys: readonly string[]; run: () => Promise<Outcome> };
export async function scanEnvironment(env: Env, request: Fetcher = fetch, extra: readonly ExtraCheck[] = []): Promise<ScanResult> {
  const probes = [...PROBES, ...extra.map<Probe>(p => ({ id: p.id, keys: p.keys, run: p.run }))];
  const results = new Map<string, ProbeResult>();
  // At most six independent calls in flight; do not probe with missing dependencies.
  const ready = probes.filter(p => p.keys.every(k => exists(env,k)));
  let cursor = 0;
  await Promise.all(Array.from({length: Math.min(6, ready.length)}, async () => {
    while (cursor < ready.length) {
      const p = ready[cursor++];
      const start = performance.now();
      let result: Outcome;
      try { result = await p.run(env,request); } catch { result = fail("network_error"); }
      results.set(p.id, { id: p.id, ...result, durationMs: Math.round(performance.now()-start) });
    }
  }));
  const variables: HealthRow[] = INVENTORY.flatMap(({group,names}) => names.map((name): HealthRow => {
    const matches = probes.filter(p => p.keys.includes(name));
    const attempts = matches.map(p => results.get(p.id)).filter((r): r is ProbeResult => !!r);
    const configured = exists(env,name);
    // For a shared credential, do not report success if any applicable check was rejected.
    const outcome = attempts.find(r => r.status === "failed") ?? attempts.find(r => r.status === "connected");
    const status: HealthStatus = !configured ? "missing" : outcome?.status ?? (matches.length ? "blocked" : "configured");
    const reason: Reason = !configured ? "not_set" : outcome?.reason ?? (matches.length ? "dependency_missing" : "not_verified");
    return { name, group, configured, status, reason, checks: matches.map(p => p.id),
      durationMs: outcome?.durationMs ?? null, httpStatus: outcome?.httpStatus ?? null };
  }));
  return { checkedAt: new Date().toISOString(), variables, probeCount: results.size };
}
