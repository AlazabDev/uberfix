const DAY_MS = 24 * 60 * 60 * 1000;

export function normalizePhoneForAttribution(phone: string): string {
  let digits = phone.replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.startsWith("0") && digits.length === 11) {
    digits = `20${digits.slice(1)}`;
  }
  return digits;
}

export async function hashPhoneForAttribution(phone: string): Promise<string> {
  const normalized = normalizePhoneForAttribution(phone);
  if (!normalized) return "";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(normalized));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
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