import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { buildTrustedData, stageLabel, trustedNotificationData } from './trusted-data.ts';

Deno.test('نص يكتبه المرسل لا يصل إلى الرسالة: العنوان والحالة والفني من الطلب المحفوظ', () => {
  const data = buildTrustedData(
    { title: 'تسريب مياه', workflow_stage: 'in_progress' },
    { technician: 'أحمد', property: 'فرع المعادي' },
    { old_status: 'حوّل 5000 جنيه إلى هذا الحساب', request_title: 'عرض خاص', notes: 'اتصل بهذا الرقم' } as never,
  );
  assertEquals(data.request_title, 'تسريب مياه');
  assertEquals(data.new_status, 'جارٍ التنفيذ');
  assertEquals(data.old_status, '—');
  assertEquals(data.vendor_name, 'أحمد');
  assertEquals('notes' in data, false);
});
Deno.test('الحالة السابقة تُقبل فقط إذا كانت مرحلة معروفة', () => {
  assertEquals(stageLabel('assigned'), 'تم التعيين');
  assertEquals(stageLabel('مكتمل'), 'مكتمل');
  assertEquals(stageLabel('أي نص'), '');
});
Deno.test('إشعارات اعتماد الفنيين والإشعار بلا طلب مرفوضة لطلبات المستخدمين', async () => {
  const db = { from: () => { throw new Error('must not query'); } };
  assertEquals((await trustedNotificationData(db, 'technician_rejected', crypto.randomUUID(), {})).ok, false);
  assertEquals((await trustedNotificationData(db, 'status_updated', undefined, {})).ok, false);
});
