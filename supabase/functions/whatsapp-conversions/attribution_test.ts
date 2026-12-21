import { assertEquals, assertMatch } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  classifyWhatsAppConversionConsent,
  extractClickToWhatsAppAttribution,
  hashPhoneForAttribution,
  normalizePhoneForAttribution,
} from "../_shared/whatsapp-conversion-attribution.ts";

Deno.test("normalizes equivalent Egyptian mobile phone formats consistently", () => {
  assertEquals(normalizePhoneForAttribution("01012345678"), "201012345678");
  assertEquals(normalizePhoneForAttribution("+201012345678"), "201012345678");
  assertEquals(normalizePhoneForAttribution("00201012345678"), "201012345678");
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