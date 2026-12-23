import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { sanitizeCreateValues } from "./app-tools.ts";

Deno.test("customer cannot set booking status through the assistant", () => {
  const r = sanitizeCreateValues("consultation_bookings", { full_name: "A", phone: "+201000000000", status: "confirmed" }, ["customer"]);
  assertEquals(r.ok, false);
});

Deno.test("customer may create a booking with the permitted fields only", () => {
  const values = { full_name: "A", email: "a@b.co", phone: "+201000000000", message: "hi" };
  const r = sanitizeCreateValues("consultation_bookings", values, []);
  assertEquals(r, { ok: true, values });
});

Deno.test("customer cannot create records in other tables", () => {
  assertEquals(sanitizeCreateValues("invoices", { amount: 0 }, ["customer"]).ok, false);
});

Deno.test("operational roles keep database rules as the only authority", () => {
  const values = { status: "confirmed" };
  assertEquals(sanitizeCreateValues("consultation_bookings", values, ["manager"]), { ok: true, values });
});
