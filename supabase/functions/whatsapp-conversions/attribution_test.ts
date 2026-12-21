import { assertEquals, assertMatch } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  classifyWhatsAppConversionConsent,
  extractClickToWhatsAppAttribution,
  isEligibleConsentBackedEvent,
  hashPhoneForAttribution,
  normalizePhoneForAttribution,
} from "../_shared/whatsapp-conversion-attribution.ts";

Deno.test("normalizes equivalent Egyptian mobile phone formats consistently", () => {
  assertEquals(normalizePhoneForAttribution("01012345678"), "201012345678");
  assertEquals(normalizePhoneForAttribution("+201012345678"), "201012345678");
  assertEquals(normalizePhoneForAttribution("00201012345678"), "201012345678");
});

Deno.test("allows only consented, evidenced events inside the seven-day attribution window", () => {
  const now = Date.parse("2026-12-21T00:00:00Z");
  const consented = {
    consent_status: "granted",
    consent_at: "2026-12-20T12:00:00Z",
    consent_message_id: "wamid.consent",
    consent_evidence_hash: "a".repeat(64),
    expires_at: "2026-12-24T00:00:00Z",
  };
  assertEquals(isEligibleConsentBackedEvent("2026-12-20T11:00:00Z", consented, now), true);
  assertEquals(isEligibleConsentBackedEvent("2026-12-12T23:59:59Z", consented, now), false);
  assertEquals(isEligibleConsentBackedEvent("2026-12-22T00:00:00Z", consented, now), false);
  assertEquals(isEligibleConsentBackedEvent("2026-12-20T11:00:00Z", { ...consented, consent_status: "denied" }, now), false);
  assertEquals(isEligibleConsentBackedEvent("2026-12-20T11:00:00Z", { ...consented, consent_evidence_hash: "" }, now), false);
});

Deno.test("requires explicit consent wording that mentions Meta and event data sharing", () => {
  assertEquals(
    classifyWhatsAppConversionConsent("أوافق على مشاركة بيانات حدث واتساب مع Meta لتحسين قياس الإعلانات"),
    "granted",
  );
  assertEquals(
    classifyWhatsAppConversionConsent("لا أوافق على إرسال بيانات الحدث إلى Meta"),
    "denied",
  );
  assertEquals(classifyWhatsAppConversionConsent("موافق على الموعد"), null);
  assertEquals(classifyWhatsAppConversionConsent("نعم أوافق"), null);
});

Deno.test("stores only a keyed phone digest", async () => {
  const digest = await hashPhoneForAttribution("01012345678", "local-test-key");
  assertMatch(digest, /^[a-f0-9]{64}$/);
  assertEquals(digest.includes("01012345678"), false);
});

Deno.test("extracts a click id only from a valid WhatsApp referral message", () => {
  const result = extractClickToWhatsAppAttribution({
    id: "wamid.example",
    timestamp: "1797811200",
    referral: { ctwa_clid: "click-identifier", source_id: "ad-123" },
  });
  assertEquals(result?.ctwaClid, "click-identifier");
  assertEquals(result?.sourceAdId, "ad-123");
  assertEquals(extractClickToWhatsAppAttribution({ id: "wamid.no-referral" }), null);
  assertEquals(extractClickToWhatsAppAttribution({
    id: "wamid.no-click-id",
    referral: { source_id: "ad-123" },
  }), null);
});