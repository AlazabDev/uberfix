import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { assignDenial, branchScope, cancelDenial, type BotCallerAccess } from './bot-access.ts';

const base: BotCallerAccess = {
  isStaff: false, isGlobalStaff: false, isApiConsumer: false, userId: null,
  verifiedPhone: null, companyId: null, branchId: null, scopes: [],
};
const request = { created_by: 'owner-1', client_phone: '+201001234567' };

Deno.test('الإلغاء: زائر بلا حساب يُرفض حتى لو عرف رقم الهاتف', () => {
  assertEquals(cancelDenial(base, request) !== null, true);
});
Deno.test('الإلغاء: صاحب الطلب أو صاحب هاتف مؤكد مطابق مسموح، وغيرهما مرفوض', () => {
  assertEquals(cancelDenial({ ...base, userId: 'owner-1' }, request), null);
  assertEquals(cancelDenial({ ...base, userId: 'u2', verifiedPhone: '+201001234567' }, request), null);
  assertEquals(cancelDenial({ ...base, userId: 'u2' }, request) !== null, true);
  assertEquals(cancelDenial({ ...base, userId: 'u2', verifiedPhone: '+201009999999' }, request) !== null, true);
});
Deno.test('الإلغاء: مفتاح API يحتاج صلاحية workflow:cancel', () => {
  assertEquals(cancelDenial({ ...base, isApiConsumer: true, scopes: ['requests:write'] }, request) !== null, true);
  assertEquals(cancelDenial({ ...base, isApiConsumer: true, scopes: ['workflow:cancel'] }, request), null);
});
Deno.test('التعيين: مفتاح API يحتاج requests:assign وشركة؛ الموظف مسموح', () => {
  assertEquals(assignDenial({ ...base, isApiConsumer: true, companyId: 'c1', scopes: ['requests:write'] }) !== null, true);
  assertEquals(assignDenial({ ...base, isApiConsumer: true, scopes: ['requests:assign'] }) !== null, true);
  assertEquals(assignDenial({ ...base, isApiConsumer: true, companyId: 'c1', scopes: ['requests:assign'] }), null);
  assertEquals(assignDenial({ ...base, isStaff: true }), null);
  assertEquals(assignDenial(base) !== null, true);
});
Deno.test('الفروع: الزائر والمفتاح غير المرتبط بشركة لا يريان فروعًا', () => {
  assertEquals('denied' in branchScope(base), true);
  assertEquals('denied' in branchScope({ ...base, isApiConsumer: true }), true);
  assertEquals(branchScope({ ...base, isApiConsumer: true, companyId: 'c1', branchId: 'b1' }), { companyId: 'c1', branchId: 'b1' });
  assertEquals(branchScope({ ...base, isStaff: true, companyId: 'c1' }), { companyId: 'c1', branchId: null });
  assertEquals(branchScope({ ...base, isStaff: true, isGlobalStaff: true }), { companyId: null, branchId: null });
});
