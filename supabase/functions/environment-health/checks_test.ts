import { INVENTORY } from "./inventory.ts";
import { scanEnvironment } from "./checks.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
const env = (values: Record<string, string>) => (key: string) => values[key];
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const noNetwork: typeof fetch = async () => { throw new Error("unexpected request"); };
const find = (scan: Awaited<ReturnType<typeof scanEnvironment>>, key: string) => {
  const row = scan.variables.find(r => r.name === key);
  assert(row, "Missing row: " + key);
  return row;
};

Deno.test("inventory has 119 unique known variable names", () => {
  const names = INVENTORY.flatMap(group => [...group.names]);
  assert(names.length === 119, "Inventory count");
  assert(new Set(names).size === names.length, "Duplicate name");
});

Deno.test("missing secrets never trigger outbound checks", async () => {
  const scan = await scanEnvironment(env({}), noNetwork);
  assert(scan.variables.every(row => row.status === "missing"), "All must be missing");
  assert(scan.probeCount === 0, "No network calls");
});

Deno.test("configured local signing secret is not reported connected", async () => {
  const scan = await scanEnvironment(env({ WEBHOOK_SECRET: "test-only-secret" }), noNetwork);
  assert(find(scan, "WEBHOOK_SECRET").status === "configured", "Presence is not connection");
  assert(!JSON.stringify(scan).includes("test-only-secret"), "No leak");
});

Deno.test("partial credentials are blocked, missing dependency stays red", async () => {
  const scan = await scanEnvironment(env({ WHATSAPP_ACCESS_TOKEN: "test-only-token" }), noNetwork);
  assert(find(scan, "WHATSAPP_ACCESS_TOKEN").status === "blocked", "Token blocked");
  assert(find(scan, "WHATSAPP_PHONE_NUMBER_ID").status === "missing", "Phone missing");
  assert(scan.probeCount === 0, "No requests with missing dependency");
});

Deno.test("authenticated shape is required for a green response", async () => {
  const scan = await scanEnvironment(env({ OPENAI_API_KEY: "unit-test-key" }), async (url, options) => {
    assert(String(url) === "https://api.openai.com/v1/models", "Fixed origin");
    assert(new Headers(options?.headers).get("Authorization") === "Bearer unit-test-key", "Actual credential used");
    assert(options?.redirect === "error", "No redirect credential forwarding");
    return response({ data: [] });
  });
  assert(find(scan, "OPENAI_API_KEY").status === "connected", "Verified");
  assert(!JSON.stringify(scan).includes("unit-test-key"), "No key in response");
});

Deno.test("HTTP 200 alone is not sufficient", async () => {
  const scan = await scanEnvironment(env({ MAPBOX_TOKEN: "unit-test-key" }), async () => response({code:"TokenMalformed", error:"unit-test-key"}));
  assert(find(scan, "MAPBOX_TOKEN").status === "failed", "Invalid token is red");
  assert(!JSON.stringify(scan).includes("unit-test-key"), "Provider payload removed");
});

Deno.test("HTTP 401 and network exceptions are sanitized", async () => {
  const scan = await scanEnvironment(env({ OPENAI_API_KEY: "unit-test-key", DEEPSEEK_API_KEY: "other-key" }), async url => {
    if (String(url).includes("openai")) return response({ error: "unit-test-key" }, 401);
    throw new Error("other-key");
  });
  assert(find(scan, "OPENAI_API_KEY").reason === "auth_rejected", "401 reason");
  assert(find(scan, "DEEPSEEK_API_KEY").reason === "network_error", "Network reason");
  assert(!/unit-test-key|other-key/.test(JSON.stringify(scan)), "No sensitive details");
});

Deno.test("shared credentials cannot be green when another applicable probe fails", async () => {
  const scan = await scanEnvironment(env({WHATSAPP_ACCESS_TOKEN:"token", WHATSAPP_PHONE_NUMBER_ID:"123", WHATSAPP_BUSINESS_ACCOUNT_ID:"456"}), async url => {
    if (String(url).includes("/123?")) return response({id:"123"});
    return response({error:"denied"},403);
  });
  assert(find(scan,"WHATSAPP_PHONE_NUMBER_ID").status === "connected", "phone passes");
  assert(find(scan,"WHATSAPP_BUSINESS_ACCOUNT_ID").status === "failed", "account fails");
  assert(find(scan,"WHATSAPP_ACCESS_TOKEN").status === "failed", "shared token not green");
});

Deno.test("unapproved Azure destinations never receive credentials", async () => {
  let calls = 0;
  const scan = await scanEnvironment(env({AZ_MODEL_ENDPOINT:"https://not-azure.example/openai/v1", AZ_MODEL_API_KEY:"key"}), async () => {
    calls++; return response({data:[]});
  });
  assert(calls === 0, "No request to unknown destination");
  assert(find(scan,"AZ_MODEL_API_KEY").reason === "invalid_configuration", "Invalid target rejected");
});

Deno.test("no raw response content in successful scan", async () => {
  const scan = await scanEnvironment(env({ETA_CLIENT_ID:"test-id", ETA_CLIENT_SECRET:"test-secret"}), async () => response({access_token:"server-access-token"}));
  const serialized = JSON.stringify(scan);
  assert(find(scan,"ETA_CLIENT_SECRET").status === "connected", "OAuth succeeded");
  assert(!/test-id|test-secret|server-access-token/.test(serialized), "Never return OAuth tokens");
});

Deno.test("newly inventoried configuration is never green merely because it is set", async () => {
  const scan = await scanEnvironment(env({ AZ_FOUNDRY_AGENT_NAME: "test-only", WHATSAPP_OTP_TEMPLATE: "test-template", PUBLIC_SITE_URL: "https://example.test" }), noNetwork);
  for (const name of ["AZ_FOUNDRY_AGENT_NAME", "WHATSAPP_OTP_TEMPLATE", "PUBLIC_SITE_URL"]) {
    assert(find(scan, name).status === "configured", "Presence only: " + name);
  }
  assert(scan.probeCount === 0, "Configuration-only values never trigger requests");
  assert(!JSON.stringify(scan).includes("test-template"), "Never serialize values");
});
