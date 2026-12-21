export const META_BUSINESS_MESSAGING_EVENTS = [
  "LeadSubmitted",
  "QualifiedLead",
  "OrderCreated",
  "Purchase",
  "OrderDelivered",
  "OrderCanceled",
  "RatingProvided",
] as const;

export type MetaBusinessMessagingEvent =
  (typeof META_BUSINESS_MESSAGING_EVENTS)[number];

export const WHATSAPP_CONSENT_NOTICE_AR =
  "لتحسين قياس أداء إعلانات واتساب، هل توافق على مشاركة بيانات حدث التحويل لهذه المحادثة مع Meta؟ لن نرسل نص المحادثة أو رقم هاتفك ضمن حدث التحويل. يمكنك الرفض بكتابة: لا أوافق على مشاركة بيانات حدث واتساب مع Meta.";

export const WHATSAPP_CONSENT_REPLY_AR =
  "أوافق على مشاركة بيانات حدث واتساب مع Meta لتحسين قياس أداء الإعلانات.";

export const WHATSAPP_STAGE_EVENT: Record<string, MetaBusinessMessagingEvent> = {
  submitted: "LeadSubmitted",
  triaged: "QualifiedLead",
  scheduled: "OrderCreated",
  completed: "OrderDelivered",
  cancelled: "OrderCanceled",
};

export const META_EVENT_LABELS: Record<MetaBusinessMessagingEvent, string> = {
  LeadSubmitted: "تقديم طلب",
  QualifiedLead: "تأهيل الطلب",
  OrderCreated: "تأكيد أمر العمل",
  Purchase: "دفع مؤكد",
  OrderDelivered: "إتمام الخدمة",
  OrderCanceled: "إلغاء الطلب",
  RatingProvided: "تقييم الخدمة",
};

export const CONVERSION_STATUS_LABELS: Record<string, string> = {
  pending: "بانتظار الإرسال",
  processing: "قيد المعالجة",
  sent: "أُرسل إلى Meta",
  failed: "فشل الإرسال",
  skipped: "تم التخطي",
};

export function isMetaBusinessMessagingEvent(
  value: string,
): value is MetaBusinessMessagingEvent {
  return (META_BUSINESS_MESSAGING_EVENTS as readonly string[]).includes(value);
}

export function mapWhatsAppStageToEvent(
  stage: string,
): MetaBusinessMessagingEvent | null {
  return WHATSAPP_STAGE_EVENT[stage.toLowerCase()] ?? null;
}

export function isConfirmedPurchase(
  status: string | null | undefined,
  paidAt: string | null | undefined,
): boolean {
  return status?.toLowerCase() === "paid" && Boolean(paidAt);
}

export function isWithinMetaEventWindow(
  eventTime: string | Date,
  now: Date = new Date(),
): boolean {
  const timestamp = eventTime instanceof Date ? eventTime.getTime() : Date.parse(eventTime);
  const age = now.getTime() - timestamp;
  return Number.isFinite(timestamp) && age >= 0 && age <= 7 * 24 * 60 * 60 * 1000;
}