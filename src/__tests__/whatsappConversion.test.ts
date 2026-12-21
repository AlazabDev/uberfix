import { describe, expect, it } from "vitest";
import {
  isConfirmedPurchase,
  isMetaBusinessMessagingEvent,
  isWithinMetaEventWindow,
  mapWhatsAppStageToEvent,
  META_BUSINESS_MESSAGING_EVENTS,
} from "@/lib/whatsappConversion";

describe("WhatsApp business messaging conversions", () => {
  it("only recognizes the supported event names configured for this integration", () => {
    expect(META_BUSINESS_MESSAGING_EVENTS).toContain("LeadSubmitted");
    expect(isMetaBusinessMessagingEvent("Purchase")).toBe(true);
    expect(isMetaBusinessMessagingEvent("Lead")).toBe(false);
    expect(isMetaBusinessMessagingEvent("MadeUpEvent")).toBe(false);
  });

  it("maps only the lifecycle stages with explicit conversion meanings", () => {
    expect(mapWhatsAppStageToEvent("triaged")).toBe("QualifiedLead");
    expect(mapWhatsAppStageToEvent("scheduled")).toBe("OrderCreated");
    expect(mapWhatsAppStageToEvent("in_progress")).toBeNull();
  });

  it("counts a purchase only after a paid state has a payment timestamp", () => {
    expect(isConfirmedPurchase("paid", "2026-12-20T12:00:00Z")).toBe(true);
    expect(isConfirmedPurchase("pending", null)).toBe(false);
    expect(isConfirmedPurchase("paid", null)).toBe(false);
  });

  it("accepts event timestamps only within the seven-day Meta window", () => {
    const now = new Date("2026-12-21T00:00:00Z");
    expect(isWithinMetaEventWindow("2026-12-20T00:00:00Z", now)).toBe(true);
    expect(isWithinMetaEventWindow("2026-12-13T00:00:00Z", now)).toBe(true);
    expect(isWithinMetaEventWindow("2026-12-12T23:59:59Z", now)).toBe(false);
    expect(isWithinMetaEventWindow("2026-12-22T00:00:00Z", now)).toBe(false);
  });
});