import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { sanitizeCreateValues, sanitizeWriteValues } from "./app-tools.ts";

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

Deno.test("staff cannot write permission, key or payment records through the assistant", () => {
  for (const table of ["user_roles", "api_consumers", "app_secrets", "payment_transactions", "audit_logs"]) {
    assertEquals(sanitizeCreateValues(table, { any: "value" }, ["admin"]).ok, false);
    assertEquals(sanitizeWriteValues(table, { any: "value" }, "update").ok, false);
  }
});

Deno.test("staff cannot set role, payment state, request stage or credential fields", () => {
  for (const field of ["role", "is_admin", "payment_status", "paid_at", "workflow_stage", "workflow_stage_v2", "webhook_secret", "api_key", "password"]) {
    assertEquals(sanitizeCreateValues("profiles", { [field]: "x" }, ["manager"]).ok, false);
    assertEquals(sanitizeWriteValues("invoices", { [field]: "x" }, "update").ok, false);
  }
});

Deno.test("an update cannot move a record to another company or owner", () => {
  for (const field of ["id", "company_id", "created_by", "user_id"]) {
    assertEquals(sanitizeWriteValues("properties", { [field]: "x" }, "update").ok, false);
  }
});

Deno.test("ordinary field updates still pass to database rules", () => {
  const values = { description: "تسريب في المطبخ", priority: "high" };
  assertEquals(sanitizeWriteValues("maintenance_requests", values, "update"), { ok: true, values });
});
