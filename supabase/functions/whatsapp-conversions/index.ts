import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { z } from "npm:zod@^4.4.3";

const SUPPORTED_EVENTS = new Set([
  "LeadSubmitted",
  "QualifiedLead",
  "OrderCreated",
  "Purchase",
  "OrderDelivered",
  "OrderCanceled",
  "RatingProvided",
]);
const EVENT_STATUSES = new Set(["pending", "processing", "sent", "failed", "skipped"]);
const ALLOWED_ROLES = new Set(["owner", "admin"]);
const GRAPH_API_VERSION = "v27.0";
const MAX_BODY_BYTES = 16_384;
// Test Events are paused until the owner selects a destination with acceptable measurement impact.
const TEST_EVENT_DELIVERY_AUTHORIZED = false;

const ActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("get_dashboard"),
    status: z.string().optional(),
    eventName: z.string().optional(),
    from: z.string().optional(),
    to: z.string().optional(),
  }),
  z.object({
    action: z.literal("save_test_config"),
    datasetId: z.string().trim().min(6).max(30).regex(/^\d+$/),
    testEventCode: z.string().trim().min(1).max(64),
  }),
  z.object({ action: z.literal("toggle_test_mode"), enabled: z.boolean() }),
  z.object({ action: z.literal("send_test_event"), eventId: z.string().uuid() }),
  z.object({ action: z.literal("requeue_event"), eventId: z.string().uuid() }),
]);

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function safeProviderMessage(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "Meta rejected the test event";
  const record = payload as Record<string, unknown>;
  const error = record.error;
  if (!error || typeof error !== "object") return "Meta rejected the test event";
  const message = (error as Record<string, unknown>).message;
  if (typeof message !== "string") return "Meta rejected the test event";
  return message.replace(/\b\d{7,}\b/g, "[redacted]").slice(0, 240);
}

function isEventStillEligible(eventTime: string, attribution: Record<string, unknown>) {
  const time = Date.parse(eventTime);
  const now = Date.now();
  const expiresAt = Date.parse(String(attribution.expires_at ?? ""));
  const consentAt = Date.parse(String(attribution.consent_at ?? ""));
  return attribution.consent_status === "granted"
    && typeof attribution.consent_message_id === "string"
    && attribution.consent_message_id.length > 0
    && typeof attribution.consent_evidence_hash === "string"
    && attribution.consent_evidence_hash.length > 0
    && Number.isFinite(consentAt)
    && Number.isFinite(time)
    && Number.isFinite(expiresAt)
    && time <= now
    && time >= now - 7 * 24 * 60 * 60 * 1000
    && expiresAt > now;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const raw = await req.text();
    if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) {
      return json({ error: "Request is too large" }, 413);
    }
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return json({ error: "Invalid JSON body" }, 400);
    }
    const parsed = ActionSchema.safeParse(body);
    if (!parsed.success) {
      return json({ error: "Invalid request", fields: parsed.error.flatten().fieldErrors }, 400);
    }

    const authorization = req.headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    if (!authorization || !supabaseUrl || !anonKey || !serviceKey) {
      return json({ error: "Unauthorized" }, 401);
    }

    const caller = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: `Bearer ${authorization}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: authData, error: authError } = await caller.auth.getUser(authorization);
    if (authError || !authData.user) return json({ error: "Unauthorized" }, 401);

    const admin = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: roleRows, error: roleError } = await admin
      .from("user_roles")
      .select("role")
      .eq("user_id", authData.user.id);
    if (roleError) {
      console.error("WhatsApp conversions role lookup failed");
      return json({ error: "Unable to verify access" }, 500);
    }
    const roles = new Set((roleRows ?? []).map((row: { role: string }) => row.role));
    if (![...roles].some((role) => ALLOWED_ROLES.has(role))) {
      return json({ error: "Forbidden" }, 403);
    }

    const { data: configRow, error: configError } = await admin
      .from("whatsapp_conversion_config")
      .select("id,dataset_id,test_event_code,enabled,mode,production_approved,permission_verified,updated_at")
      .eq("id", "default")
      .maybeSingle();
    if (configError) {
      console.error("WhatsApp conversions configuration read failed");
      return json({ error: "Unable to load settings" }, 500);
    }
    const config = configRow ?? {
      id: "default",
      dataset_id: null,
      test_event_code: null,
      enabled: false,
      mode: "disabled",
      production_approved: false,
      permission_verified: false,
      updated_at: null,
    };

    const action = parsed.data;
    if (action.action === "get_dashboard") {
      let query = admin
        .from("whatsapp_conversion_events")
        .select("id,event_id,event_name,source_type,source_id,maintenance_request_id,attribution_id,event_time,custom_data,status,attempts,response_code,response_reference,error_message,next_retry_at,sent_at,created_at")
        .order("created_at", { ascending: false })
        .limit(200);
      if (action.status && EVENT_STATUSES.has(action.status)) query = query.eq("status", action.status);
      if (action.eventName && SUPPORTED_EVENTS.has(action.eventName)) query = query.eq("event_name", action.eventName);
      if (action.from && Number.isFinite(Date.parse(action.from))) query = query.gte("event_time", action.from);
      if (action.to && Number.isFinite(Date.parse(action.to))) query = query.lte("event_time", `${action.to}T23:59:59.999Z`);

      const { data: events, error: eventsError } = await query;
      if (eventsError) {
        console.error("WhatsApp conversions event list failed");
        return json({ error: "Unable to load event history" }, 500);
      }
      const statusEntries = await Promise.all([...EVENT_STATUSES].map(async (status) => {
        const { count, error } = await admin.from("whatsapp_conversion_events")
          .select("id", { count: "exact", head: true }).eq("status", status);
        return [status, error ? 0 : count ?? 0] as const;
      }));

      return json({
        config: {
          datasetId: config.dataset_id,
          testEventCode: config.test_event_code,
          enabled: config.enabled,
          mode: config.mode,
          productionApproved: false,
          permissionVerified: config.permission_verified,
          updatedAt: config.updated_at,
          hasWhatsAppToken: Boolean(Deno.env.get("WHATSAPP_ACCESS_TOKEN")),
          hasBusinessAccountId: Boolean(Deno.env.get("WHATSAPP_BUSINESS_ACCOUNT_ID")),
        },
        counts: Object.fromEntries(statusEntries),
        events: events ?? [],
      });
    }

    if (action.action === "save_test_config") {
      const { error } = await admin.from("whatsapp_conversion_config").upsert({
        id: "default",
        dataset_id: action.datasetId,
        test_event_code: action.testEventCode,
        enabled: false,
        mode: "disabled",
        production_approved: false,
        permission_verified: false,
        updated_by: authData.user.id,
        updated_at: new Date().toISOString(),
      });
      if (error) {
        console.error("WhatsApp conversions test settings could not be saved");
        return json({ error: "Unable to save test settings" }, 500);
      }
      return json({ ok: true, message: "Test settings saved; sending remains disabled." });
    }

    if (action.action === "toggle_test_mode") {
      if (action.enabled) {
        if (!config.dataset_id || !config.test_event_code) {
          return json({ error: "Add the dataset ID and test event code first." }, 409);
        }
        if (!Deno.env.get("WHATSAPP_ACCESS_TOKEN") || !Deno.env.get("WHATSAPP_BUSINESS_ACCOUNT_ID")) {
          return json({ error: "WhatsApp Business credentials are not configured." }, 503);
        }
      }
      const { error } = await admin.from("whatsapp_conversion_config").upsert({
        id: "default",
        enabled: action.enabled,
        mode: action.enabled ? "test" : "disabled",
        production_approved: false,
        updated_by: authData.user.id,
        updated_at: new Date().toISOString(),
      });
      if (error) {
        console.error("WhatsApp conversions mode could not be changed");
        return json({ error: "Unable to update test mode" }, 500);
      }
      return json({ ok: true, mode: action.enabled ? "test" : "disabled" });
    }

    if (action.action === "requeue_event") {
      const { data: event, error: eventError } = await admin
        .from("whatsapp_conversion_events")
        .select("id,status,attribution_id,event_time")
        .eq("id", action.eventId)
        .maybeSingle();
      if (eventError || !event) return json({ error: "Event not found" }, 404);
      if (event.status !== "failed" || !event.attribution_id) {
        return json({ error: "Only consented failed events can be requeued." }, 409);
      }
      const { data: attribution } = await admin.from("whatsapp_conversion_attributions")
        .select("consent_status,consent_at,consent_message_id,consent_evidence_hash,expires_at")
        .eq("id", event.attribution_id).maybeSingle();
      if (!attribution || !isEventStillEligible(event.event_time, attribution)) {
        await admin.from("whatsapp_conversion_events").update({
          status: "skipped",
          error_message: "customer_consent_or_attribution_window_not_valid",
          next_retry_at: null,
          updated_at: new Date().toISOString(),
        }).eq("id", event.id);
        return json({ error: "Consent or the attribution window is no longer valid." }, 409);
      }
      const { error } = await admin.from("whatsapp_conversion_events").update({
        status: "pending",
        error_message: null,
        next_retry_at: null,
        updated_at: new Date().toISOString(),
      }).eq("id", event.id).eq("status", "failed");
      if (error) return json({ error: "Unable to requeue event" }, 500);
      return json({ ok: true, message: "Event returned to the test queue; no production event was sent." });
    }

    if (action.action === "send_test_event") {
      if (!TEST_EVENT_DELIVERY_AUTHORIZED) {
        return json({ error: "Meta event delivery is paused until a test destination is approved." }, 409);
      }
      if (config.mode !== "test" || config.enabled !== true || !config.test_event_code || !config.dataset_id) {
        return json({ error: "Test mode is not enabled or configured." }, 409);
      }
      const accessToken = Deno.env.get("WHATSAPP_ACCESS_TOKEN");
      const wabaId = Deno.env.get("WHATSAPP_BUSINESS_ACCOUNT_ID");
      if (!accessToken || !wabaId) return json({ error: "Meta credentials are not configured." }, 503);

      const { data: event, error: eventError } = await admin
        .from("whatsapp_conversion_events")
        .select("id,event_id,event_name,event_time,custom_data,status,attribution_id,attempts")
        .eq("id", action.eventId)
        .maybeSingle();
      if (eventError || !event) return json({ error: "Event not found" }, 404);
      if (!SUPPORTED_EVENTS.has(event.event_name) || event.status !== "pending" || !event.attribution_id) {
        return json({ error: "Only eligible pending events can be sent in test mode." }, 409);
      }
      const { data: attribution, error: attributionError } = await admin
        .from("whatsapp_conversion_attributions")
        .select("waba_id,ctwa_clid,consent_status,consent_at,consent_message_id,consent_evidence_hash,expires_at")
        .eq("id", event.attribution_id)
        .maybeSingle();
      if (attributionError || !attribution) return json({ error: "Attribution not found" }, 404);
      if (attribution.waba_id !== wabaId || !isEventStillEligible(event.event_time, attribution)) {
        return json({ error: "Consent, account match, or attribution window check failed." }, 409);
      }

      const payloadEvent: Record<string, unknown> = {
        event_name: event.event_name,
        event_time: Math.floor(Date.parse(event.event_time) / 1000),
        event_id: event.event_id,
        action_source: "business_messaging",
        messaging_channel: "whatsapp",
        user_data: {
          whatsapp_business_account_id: wabaId,
          ctwa_clid: attribution.ctwa_clid,
        },
      };
      if (event.custom_data && Object.keys(event.custom_data).length) {
        payloadEvent.custom_data = event.custom_data;
      }

      let response: Response;
      let responsePayload: Record<string, unknown> = {};
      try {
        response = await fetch(`https://graph.facebook.com/${GRAPH_API_VERSION}/${config.dataset_id}/events`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ data: [payloadEvent], test_event_code: config.test_event_code }),
          signal: AbortSignal.timeout(20_000),
        });
        const responseText = await response.text();
        try {
          responsePayload = JSON.parse(responseText);
        } catch {
          responsePayload = {};
        }
      } catch {
        await admin.from("whatsapp_conversion_events").update({
          response_code: null,
          response_reference: null,
          error_message: "test_connection_failed",
          status: "failed",
          attempts: (event.attempts ?? 0) + 1,
          updated_at: new Date().toISOString(),
        }).eq("id", event.id);
        return json({ error: "Could not reach Meta; the real event remains pending." }, 502);
      }

      const receivedCount = Number(responsePayload.events_received ?? 0);
      const messages = Array.isArray(responsePayload.messages) ? responsePayload.messages : [];
      const accepted = response.ok && receivedCount > 0;
      const providerError = safeProviderMessage(responsePayload);
      const error = accepted ? null : response.ok && messages.length
        ? "Meta reported an event validation warning; inspect the test result in Events Manager."
        : providerError;
      const fbtraceId = typeof responsePayload.fbtrace_id === "string"
        ? responsePayload.fbtrace_id.slice(0, 120)
        : null;

      await admin.from("whatsapp_conversion_events").update({
        response_code: response.status,
        response_reference: fbtraceId,
        error_message: error,
        status: accepted ? "pending" : "failed",
        attempts: (event.attempts ?? 0) + 1,
        updated_at: new Date().toISOString(),
      }).eq("id", event.id);
      if (accepted) {
        await admin.from("whatsapp_conversion_config").update({
          permission_verified: true,
          updated_at: new Date().toISOString(),
        }).eq("id", "default");
        return json({
          ok: true,
          testAccepted: true,
          eventsReceived: receivedCount,
          fbtraceId,
          eventStatus: "pending",
          message: "Meta accepted the test event. The business event remains pending and was not sent in production.",
        });
      }
      return json({
        error: "Meta did not accept the test event.",
        providerStatus: response.status,
        details: error,
        fbtraceId,
        eventStatus: "pending",
      }, response.status >= 400 ? 502 : 422);
    }

    return json({ error: "Unsupported action" }, 400);
  } catch (error) {
    console.error("Unexpected WhatsApp conversions error", error instanceof Error ? error.message : "unknown");
    return json({ error: "Internal server error" }, 500);
  }
});