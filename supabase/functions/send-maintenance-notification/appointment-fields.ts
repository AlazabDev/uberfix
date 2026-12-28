/**
 * قيم الموعد واسم الفني تصل من المتصل وتُرسل للعميل داخل رسالة باسم الشركة.
 * تُقبل فقط إذا كانت بصيغة تاريخ أو وقت أو اسم؛ أي نص آخر يُحذف فتُرسل الرسالة بدونه.
 */
const DATE_WORDS = new Set([
  'يناير', 'فبراير', 'مارس', 'أبريل', 'ابريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'اغسطس',
  'سبتمبر', 'أكتوبر', 'اكتوبر', 'نوفمبر', 'ديسمبر',
  'السبت', 'الأحد', 'الاحد', 'الاثنين', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الاربعاء', 'الخميس', 'الجمعة',
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
  'saturday', 'sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday',
  'sat', 'sun', 'mon', 'tue', 'wed', 'thu', 'fri',
]);
const D = '[0-9٠-٩]';
const TIME_PART = `${D}{1,2}:${D}{2}(?::${D}{2})?(?:\\s*(?:am|pm|ص|م|صباحًا|صباحا|مساءً|مساء))?`;
const TIME_RE = new RegExp(`^${TIME_PART}(?:\\s*(?:-|–|إلى|الى|to)\\s*${TIME_PART})?$`, 'i');
const NAME_RE = /^[\p{L}\p{M}\p{N} .'()\-]{1,60}$/u;

export function cleanScheduledDate(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!text || text.length > 40) return undefined;
  const iso = text.match(/^(\d{4}-\d{2}-\d{2})(?:[T ][\d:.+\-Z]*)?$/);
  if (iso) return iso[1];
  const tokens = text.split(/[\s,،\/.\-]+/).filter(Boolean);
  if (!tokens.length || tokens.length > 6) return undefined;
  const dateLike = tokens.every((token) => /^[0-9٠-٩]{1,4}$/.test(token) || DATE_WORDS.has(token.toLowerCase()));
  return dateLike ? text : undefined;
}

export function cleanScheduledTime(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length <= 30 && TIME_RE.test(text) ? text : undefined;
}

export function cleanTechnicianName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/\s+/g, ' ').trim();
  if (!NAME_RE.test(text) || /[0-9٠-٩]{7,}/.test(text)) return undefined;
  return text;
}

export function cleanAppointmentFields(body: { scheduled_date?: unknown; scheduled_time?: unknown; technician_name?: unknown }) {
  return {
    scheduled_date: cleanScheduledDate(body.scheduled_date),
    scheduled_time: cleanScheduledTime(body.scheduled_time),
    technician_name: cleanTechnicianName(body.technician_name),
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** يختار الموعد المحفوظ: أحدث موعد غير ملغى للطلب، ثم الموعد المفضل المسجل على الطلب. */
export function pickStoredSchedule(
  appointment: { appointment_date?: unknown; appointment_time?: unknown } | null | undefined,
  request: { preferred_date?: unknown; preferred_time?: unknown } | null | undefined,
) {
  const time = (value: unknown) => typeof value === 'string' ? value.replace(/^(\d{1,2}:\d{2}):\d{2}$/, '$1') : value;
  return {
    scheduled_date: cleanScheduledDate(appointment?.appointment_date) ?? cleanScheduledDate(request?.preferred_date),
    scheduled_time: cleanScheduledTime(time(appointment?.appointment_time)) ?? cleanScheduledTime(time(request?.preferred_time)),
  };
}

/** موعد الزيارة كما هو محفوظ للطلب؛ يُستخدم بدل ما يرسله المستخدم عند إرسال الرسالة للعميل. */
export async function storedAppointmentFields(db: any, requestId: unknown) {
  if (typeof requestId !== 'string' || !UUID_RE.test(requestId)) return pickStoredSchedule(null, null);
  const [appointment, request] = await Promise.all([
    db.from('appointments').select('appointment_date, appointment_time')
      .or(`request_id.eq.${requestId},maintenance_request_id.eq.${requestId}`)
      .neq('status', 'cancelled').order('created_at', { ascending: false }).limit(1).maybeSingle(),
    db.from('maintenance_requests').select('*').eq('id', requestId).maybeSingle(),
  ]);
  return pickStoredSchedule(appointment.data, request.data);
}
