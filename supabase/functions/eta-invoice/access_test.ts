import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { canActOnInvoice, hasEtaRole } from "./access.ts";

const A = "11111111-1111-1111-1111-111111111111";
const B = "22222222-2222-2222-2222-222222222222";
const manager = { userId: "u-manager", roles: ["manager"], companyId: A };

Deno.test("مدير يقدّم فاتورة شركته فقط", () => {
  assertEquals(canActOnInvoice(manager, { createdBy: "someone", companyId: A }), true);
  assertEquals(canActOnInvoice(manager, { createdBy: "someone", companyId: B }), false);
});

Deno.test("مدير بلا شركة أو فاتورة بلا شركة: مرفوض إلا إذا أنشأها بنفسه", () => {
  assertEquals(canActOnInvoice({ ...manager, companyId: null }, { createdBy: "someone", companyId: A }), false);
  assertEquals(canActOnInvoice({ ...manager, companyId: null }, { createdBy: "someone", companyId: null }), false);
  assertEquals(canActOnInvoice(manager, { createdBy: "someone", companyId: null }), false);
  assertEquals(canActOnInvoice({ ...manager, companyId: null }, { createdBy: "u-manager", companyId: B }), true);
});

Deno.test("الصلاحية المالية العامة تشمل كل الفواتير", () => {
  for (const role of ["owner", "admin", "finance", "accounting"]) {
    assertEquals(canActOnInvoice({ userId: "u", roles: [role], companyId: null }, { createdBy: null, companyId: B }), true);
  }
});

Deno.test("الأدوار غير المالية مرفوضة حتى داخل شركتها", () => {
  for (const role of ["staff", "technician", "customer", "dispatcher"]) {
    assertEquals(hasEtaRole([role]), false);
    assertEquals(canActOnInvoice({ userId: "u", roles: [role], companyId: A }, { createdBy: "u", companyId: A }), false);
  }
});
