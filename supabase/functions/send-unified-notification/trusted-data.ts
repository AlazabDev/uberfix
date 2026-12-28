// محتوى الإشعار الذي يطلبه مستخدم يُبنى من بيانات الطلب المحفوظة، لا مما يكتبه المرسل.
// الاستدعاءات الداخلية الموثوقة (مفتاح الخدمة) تحتفظ ببياناتها كما هي.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** أنواع الإشعارات التي يجوز لمستخدم طلب إرسالها؛ إشعارات اعتماد الفنيين داخلية فقط. */
export const USER_NOTIFICATION_TYPES = new Set([
  'request_created', 'status_updated', 'vendor_assigned', 'sla_warning', 'request_completed',
]);

export const STAGE_LABELS: Record<string, string> = {
  draft: 'مسودة', submitted: 'مُرسل', pending: 'قيد الانتظار', acknowledged: 'تم الاستلام', triaged: 'تمت المراجعة',
  assigned: 'تم التعيين', scheduled: 'تمت الجدولة', in_progress: 'جارٍ التنفيذ', inspection: 'قيد الفحص',
  waiting_parts: 'بانتظار قطع الغيار', on_hold: 'معلّق', completed: 'مكتمل', billed: 'تمت الفوترة', paid: 'مدفوع',
  handover_to_admin: 'تسليم للإدارة', closed: 'مغلق', cancelled: 'ملغى', rejected: 'مرفوض',
};

/** اسم المرحلة بالعربية إذا كانت مرحلة معروفة؛ أي نص آخر يُحذف. */
export function stageLabel(value: unknown): string {
  if (typeof value !== 'string') return '';
  const key = value.trim().toLowerCase();
  if (STAGE_LABELS[key]) return STAGE_LABELS[key];
  return Object.values(STAGE_LABELS).includes(value.trim()) ? value.trim() : '';
}

export interface StoredRequestFacts {
  title?: string | null;
  workflow_stage?: string | null;
  status?: string | null;
  sla_due_date?: string | null;
}

export function buildTrustedData(
  request: StoredRequestFacts,
  names: { technician?: string | null; property?: string | null },
  callerData: { old_status?: unknown } | null | undefined,
) {
  const current = stageLabel(request.workflow_stage) || stageLabel(request.status);
  return {
    request_title: request.title ?? 'طلب صيانة',
    request_status: current,
    old_status: stageLabel(callerData?.old_status) || '—',
    new_status: current,
    vendor_name: names.technician ?? '',
    property_name: names.property ?? '',
    sla_deadline: request.sla_due_date
      ? new Date(request.sla_due_date).toLocaleString('ar-EG', { timeZone: 'Africa/Cairo' })
      : '',
  };
}

export async function trustedNotificationData(
  db: any, type: unknown, requestId: unknown, callerData: { old_status?: unknown } | null | undefined,
): Promise<{ ok: true; data: ReturnType<typeof buildTrustedData> } | { ok: false; error: string }> {
  if (typeof type !== 'string' || !USER_NOTIFICATION_TYPES.has(type)) {
    return { ok: false, error: 'This notification type is sent by the system only' };
  }
  if (typeof requestId !== 'string' || !UUID_RE.test(requestId)) {
    return { ok: false, error: 'request_id is required' };
  }
  const { data: request, error } = await db.from('maintenance_requests').select('*').eq('id', requestId).maybeSingle();
  if (error || !request) return { ok: false, error: 'Request not found' };
  const [technician, property] = await Promise.all([
    request.assigned_technician_id
      ? db.from('technicians').select('name').eq('id', request.assigned_technician_id).maybeSingle()
      : Promise.resolve({ data: null }),
    request.property_id
      ? db.from('properties').select('name').eq('id', request.property_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  return {
    ok: true,
    data: buildTrustedData(request, { technician: technician.data?.name, property: property.data?.name }, callerData),
  };
}
