import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { createPropertyQrToken } from '../_shared/property-qr-token.ts';
import { resolvePublicRouting, type PropertyRow } from './routing.ts';

const SECRET = 'test-signing-secret';
const PROPERTY_ID = '11111111-1111-4111-8111-111111111111';
const property: PropertyRow = { id: PROPERTY_ID, name: 'فرع المعادي', address: 'شارع 9', company_id: 'company-a', qr_token_version: 1 };

function deps(row: PropertyRow | null) {
  let loads = 0;
  return {
    get loads() { return loads; },
    signingSecret: SECRET,
    loadProperty: () => { loads += 1; return Promise.resolve(row); },
  };
}

Deno.test('النموذج العام لا يبحث عن شركة أو فرع ولا يختار شركة', async () => {
  const d = deps(property);
  const r = await resolvePublicRouting({ statedBranchName: 'فرع المعادي', statedCompanyName: 'أبو عوف' }, d);
  assertEquals(d.loads, 0);
  assertEquals(r.companyId, undefined);
  assertEquals(r.propertyId, undefined);
  assertEquals(r.staffNote.includes('فرع المعادي'), true);
});

Deno.test('معرّف عقار دون رمز موقّع لا يربط الطلب بالعقار ولا بشركته', async () => {
  const d = deps(property);
  const r = await resolvePublicRouting({ propertyId: PROPERTY_ID }, d);
  assertEquals(d.loads, 0);
  assertEquals(r.propertyVerified, false);
  assertEquals(r.propertyId, undefined);
  assertEquals(r.companyId, undefined);
  assertEquals(r.propertyAddress, undefined);
  assertEquals(r.metadata.claimed_property_id, PROPERTY_ID);
});

Deno.test('رمز خاطئ أو رمز عقار آخر يُعامل كعقار غير مثبت', async () => {
  const other = await createPropertyQrToken('22222222-2222-4222-8222-222222222222', SECRET, 1);
  for (const qrToken of ['not-a-token', other]) {
    const r = await resolvePublicRouting({ propertyId: PROPERTY_ID, qrToken }, deps(property));
    assertEquals(r.propertyVerified, false);
    assertEquals(r.companyId, undefined);
  }
});

Deno.test('عقار غير موجود وعقار موجود دون إثبات يعطيان النتيجة نفسها', async () => {
  const qrToken = 'A'.repeat(43);
  const missing = await resolvePublicRouting({ propertyId: PROPERTY_ID, qrToken }, deps(null));
  const existing = await resolvePublicRouting({ propertyId: PROPERTY_ID, qrToken }, deps(property));
  assertEquals(missing, existing);
});

Deno.test('رمز موقّع صالح يربط الطلب بالعقار وشركته', async () => {
  const qrToken = await createPropertyQrToken(PROPERTY_ID, SECRET, 1);
  const r = await resolvePublicRouting({ propertyId: PROPERTY_ID, qrToken }, deps(property));
  assertEquals(r.propertyVerified, true);
  assertEquals(r.propertyId, PROPERTY_ID);
  assertEquals(r.companyId, 'company-a');
  assertEquals(r.metadata.claimed_property_id, undefined);
});

Deno.test('رمز صدر قبل إبطال رموز العقار لا يُقبل', async () => {
  const qrToken = await createPropertyQrToken(PROPERTY_ID, SECRET, 1);
  const r = await resolvePublicRouting({ propertyId: PROPERTY_ID, qrToken }, deps({ ...property, qr_token_version: 2 }));
  assertEquals(r.propertyVerified, false);
});
