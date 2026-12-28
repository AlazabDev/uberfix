import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { inInvoiceScope, isFinanceWide } from './invoice-scope.ts';

Deno.test('المدير والموظف ليسا ضمن الأدوار المالية العامة', () => {
  assertEquals(isFinanceWide(['manager', 'staff']), false);
  assertEquals(isFinanceWide(['finance']), true);
  assertEquals(isFinanceWide(['owner']), true);
});
Deno.test('فاتورة شركة أخرى خارج النطاق، وفاتورة الشركة نفسها أو التي أنشأها داخل النطاق', () => {
  const caller = { userId: 'u1', companyId: 'c1' };
  assertEquals(inInvoiceScope(caller, { createdBy: 'u9', companyId: 'c2' }), false);
  assertEquals(inInvoiceScope(caller, { createdBy: 'u9', companyId: 'c1' }), true);
  assertEquals(inInvoiceScope(caller, { createdBy: 'u1', companyId: 'c2' }), true);
  assertEquals(inInvoiceScope({ userId: 'u1', companyId: null }, { createdBy: 'u9', companyId: null }), false);
});
