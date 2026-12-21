const DAY_MS = 24 * 60 * 60 * 1000;

export type WhatsAppConversionConsent = "granted" | "denied";

export function normalizePhoneForAttribution(phone: string): string {
  let digits = phone.replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.startsWith("0") && digits.length === 11) {
    digits = `20${digits.slice(1)}`;
  }
  return digits;
}

async function hmacHex(message: string, secret: string): Promise<string> {
  if (!message || !secret) return "";
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function hashPhoneForAttribution(
  phone: string,
  secret = Deno.env.get("META_CONVERSION_PHONE_HASH_SECRET") ?? "",
): Promise<string> {
  const normalized = normalizePhoneForAttribution(phone);
  return hmacHex(normalized, secret);
}

export function isEligibleConsentBackedEvent(
  eventTime: string,
  attribution: Record<string, unknown>,
  now = Date.now(),
): boolean {
  const time = Date.parse(eventTime);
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
    && time >= now - 7 * DAY_MS
    && expiresAt > now;
}

export function extractClickToWhatsAppAttribution(message: unknown): {
  ctwaClid: string;
  sourceAdId: string | null;
  messageId: string;
  capturedAt: string;
} | null {
  if (!message || typeof message !== "object") return null;
  const record = message as Record<string, unknown>;
  const referral = record.referral;
  if (!referral || typeof referral !== "object") return null;
  const referralRecord = referral as Record<string, unknown>;
  const ctwaClid = typeof referralRecord.ctwa_clid === "string"
    ? referralRecord.ctwa_clid.trim()
    : "";
  const messageId = typeof record.id === "string" ? record.id.trim() : "";
  if (!ctwaClid || ctwaClid.length > 1000 || !messageId || messageId.length > 255) return null;

  const seconds = Number(record.timestamp);
  const timestamp = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : Date.now();
  const sourceAdId = typeof referralRecord.source_id === "string"
    ? referralRecord.source_id.slice(0, 100)
    : null;
  return {
    ctwaClid,
    sourceAdId,
    messageId,
    capturedAt: new Date(timestamp).toISOString(),
  };
}

export async function captureClickToWhatsAppAttribution(
  admin: any,
  input: {
    message: unknown;
    phone: string;
    wabaId: string;
    phoneNumberId: string;
  },
): Promise<boolean> {
  const click = extractClickToWhatsAppAttribution(input.message);
  const phoneHash = await hashPhoneForAttribution(input.phone);
  const wabaId = input.wabaId.trim();
  const phoneNumberId = input.phoneNumberId.trim();
  if (!click || !phoneHash || !wabaId || !phoneNumberId) return false;

  const capturedAt = new Date(click.capturedAt);
  const expiresAt = new Date(capturedAt.getTime() + 7 * DAY_MS);
  const { error } = await admin.from("whatsapp_conversion_attributions").upsert(
    {
      waba_id: wabaId,
      phone_number_id: phoneNumberId,
      contact_phone_hash: phoneHash,
      ctwa_clid: click.ctwaClid,
      source_ad_id: click.sourceAdId,
      first_message_id: click.messageId,
      captured_at: click.capturedAt,
      expires_at: expiresAt.toISOString(),
    },
    { onConflict: "first_message_id", ignoreDuplicates: true },
  );

  if (error) {
    console.error("WhatsApp click attribution could not be stored");
    return false;
  }
  return true;
}

export async function linkRecentAttributionToRequest(
  admin: any,
  requestId: string,
  phone: string,
): Promise<boolean> {
  const phoneHash = await hashPhoneForAttribution(phone);
  if (!phoneHash || !requestId) return false;

  const { data: attribution, error: lookupError } = await admin
    .from("whatsapp_conversion_attributions")
    .select("id")
    .eq("contact_phone_hash", phoneHash)
    .is("request_id", null)
    .gt("expires_at", new Date().toISOString())
    .order("captured_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (lookupError || !attribution?.id) return false;
  const { error } = await admin
    .from("whatsapp_conversion_attributions")
    .update({ request_id: requestId, updated_at: new Date().toISOString() })
    .eq("id", attribution.id)
    .is("request_id", null);

  if (error) {
    console.error("WhatsApp click attribution could not be linked to the request");
    return false;
  }
  return true;
}

function normalizeConsentText(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/[\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function classifyWhatsAppConversionConsent(text: string): WhatsAppConversionConsent | null {
  const normalized = normalizeConsentText(text);
  const mentionsMeta = /(^|\s)(meta|ميتا)(\s|$)/u.test(normalized);
  const mentionsDataOrEvents = /(بيانات|احداث|حدث|تحويل|conversion|event)/u.test(normalized);
  const mentionsSharing = /(مشارك|ارسال|افصاح|share|sharing|send|sending)/u.test(normalized);
  if (!mentionsMeta || !mentionsDataOrEvents || !mentionsSharing) return null;

  const denial = /(لا اوافق|مش موافق|غير موافق|ارفض|لا اسمح|لا اقبل|لا اريد|لا ترغب|do not consent|don t consent|i do not agree|i disagree|opt out)/u.test(normalized);
  if (denial) return "denied";

  const affirmative = /(اوافق|موافق|موافقه|اقبل|اسمح|نعم|agree|consent|opt in)/u.test(normalized);
  return affirmative ? "granted" : null;
}

export async function recordWhatsAppConversionConsent(
  admin: any,
  input: { phone: string; messageId: string; messageText: string; consent: WhatsAppConversionConsent },
): Promise<boolean> {
  const phoneHash = await hashPhoneForAttribution(input.phone);
  const normalizedEvidence = normalizeConsentText(input.messageText);
  if (!phoneHash || !input.messageId || !normalizedEvidence) return false;
  const evidenceHash = await hmacHex(
    normalizedEvidence,
    Deno.env.get("META_CONVERSION_PHONE_HASH_SECRET") ?? "",
  );
  if (!evidenceHash) return false;
  const now = new Date().toISOString();

  const { data: attribution, error: lookupError } = await admin
    .from("whatsapp_conversion_attributions")
    .select("id")
    .eq("contact_phone_hash", phoneHash)
    .gt("expires_at", now)
    .order("captured_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (lookupError || !attribution?.id) return false;
  const { error } = await admin
    .from("whatsapp_conversion_attributions")
    .update({
      consent_status: input.consent,
      consent_at: input.consent === "granted" ? now : null,
      consent_message_id: input.messageId.slice(0, 255),
      consent_evidence_hash: evidenceHash,
      updated_at: now,
    })
    .eq("id", attribution.id);

  if (error) {
    console.error("WhatsApp conversion consent could not be recorded");
    return false;
  }
  return true;
}