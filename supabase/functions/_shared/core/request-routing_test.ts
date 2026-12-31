import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { canChooseRouting, isTrustedServerCaller, stripUntrustedRouting } from './request-routing.ts';

Deno.test('مفتاح الخدمة فقط يُعد دالة خادم موثوقة', () => {
  assertEquals(isTrustedServerCaller('Bearer service-key', 'service-key'), true);
  assertEquals(isTrustedServerCaller('Bearer anon-key', 'service-key'), false);
  assertEquals(isTrustedServerCaller(null, 'service-key'), false);
  assertEquals(isTrustedServerCaller('Bearer ', ''), false);
});

Deno.test('زائر على قناة عامة لا يختار شركة أو فرعًا أو عقارًا أو فنيًا', () => {
  const body: Record<string, unknown> = {
    channel: 'public_form', client_name: 'زائر', company_id: 'c2', branch_id: 'b2', property_id: 'p2', assigned_technician_id: 't1',
  };
  const allowed = canChooseRouting({ hasConsumer: false, channel: 'public_form', trustedServer: false });
  assertEquals(allowed, false);
  assertEquals(stripUntrustedRouting(body, allowed).sort(), ['assigned_technician_id', 'branch_id', 'company_id', 'property_id']);
  assertEquals(body, { channel: 'public_form', client_name: 'زائر' });
});

Deno.test('دالة الخادم والقناة الداخلية ومستهلك API يحتفظون بحقول التوجيه', () => {
  for (const opts of [
    { hasConsumer: false, channel: 'qr_guest', trustedServer: true },
    { hasConsumer: false, channel: 'internal', trustedServer: false },
    { hasConsumer: true, channel: 'api', trustedServer: false },
  ]) {
    const body: Record<string, unknown> = { company_id: 'c1', property_id: 'p1' };
    assertEquals(stripUntrustedRouting(body, canChooseRouting(opts)), []);
    assertEquals(body.property_id, 'p1');
  }
});
