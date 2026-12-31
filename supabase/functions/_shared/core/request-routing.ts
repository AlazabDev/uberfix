/**
 * من يحق له تحديد الشركة أو الفرع أو العقار أو الفني عند إنشاء طلب.
 *
 * القنوات العامة تُستدعى أيضًا من المتصفح مباشرة، فاسم القناة ليس إثباتًا.
 * الحقول التالية تُقبل فقط من دالة خادم تحمل مفتاح الخدمة، أو من قناة internal
 * التي يثبّت الباب شركتها من جلسة المستخدم، أو من مستهلك API موثّق.
 */

const ROUTING_FIELDS = ['company_id', 'branch_id', 'property_id', 'assigned_technician_id'] as const;

export function isTrustedServerCaller(authorization: string | null, serviceRoleKey: string): boolean {
  if (!serviceRoleKey || !authorization) return false;
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? '';
  if (token.length !== serviceRoleKey.length) return false;
  let mismatch = 0;
  for (let i = 0; i < token.length; i += 1) mismatch |= token.charCodeAt(i) ^ serviceRoleKey.charCodeAt(i);
  return mismatch === 0;
}

export function canChooseRouting(opts: { hasConsumer: boolean; channel: string; trustedServer: boolean }): boolean {
  return opts.hasConsumer || opts.trustedServer || opts.channel === 'internal';
}

/** يحذف حقول التوجيه من طلب غير موثوق، فتتولى البوابة قائمة الاستقبال العامة. */
export function stripUntrustedRouting(body: Record<string, unknown>, allowed: boolean): string[] {
  if (allowed) return [];
  const removed: string[] = [];
  for (const field of ROUTING_FIELDS) {
    if (body[field] !== undefined && body[field] !== null && body[field] !== '') removed.push(field);
    delete body[field];
  }
  return removed;
}
