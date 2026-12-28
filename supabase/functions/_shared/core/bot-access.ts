// قواعد من يحق له تنفيذ إجراءات البوت الحساسة. دوال خالصة ليسهل اختبارها.
import { phonesMatch } from '../phone.ts';

export interface BotCallerAccess {
  isStaff: boolean;
  isGlobalStaff: boolean;
  isApiConsumer: boolean;
  userId: string | null;
  verifiedPhone: string | null;
  companyId: string | null;
  branchId: string | null;
  /** صلاحيات مفتاح API كما هي محفوظة له، لا كما يرسلها. */
  scopes: string[];
}

export function consumerHasScope(scopes: string[], required: string): boolean {
  return scopes.includes('*') || scopes.includes(required);
}

/** سبب رفض الإلغاء، أو null إذا كان مسموحًا. رقم هاتف يرسله المتصل ليس إثباتًا. */
export function cancelDenial(
  caller: BotCallerAccess,
  request: { created_by?: string | null; client_phone?: string | null },
): string | null {
  if (caller.isStaff) return null;
  if (caller.isApiConsumer) {
    return consumerHasScope(caller.scopes, 'workflow:cancel')
      ? null
      : 'مفتاح API لا يملك صلاحية إلغاء الطلبات (workflow:cancel)';
  }
  if (!caller.userId) return 'يجب تسجيل الدخول بحساب صاحب الطلب لإلغائه';
  const owns = request.created_by === caller.userId
    || (!!caller.verifiedPhone && phonesMatch(caller.verifiedPhone, request.client_phone));
  return owns ? null : 'غير مصرح بالوصول إلى هذا الطلب';
}

/** سبب رفض تعيين فني، أو null إذا كان مسموحًا. */
export function assignDenial(caller: BotCallerAccess): string | null {
  if (caller.isStaff) return null;
  if (!caller.isApiConsumer) return 'غير مصرح: تعيين الفنيين يتطلب صلاحية تشغيلية';
  if (!consumerHasScope(caller.scopes, 'requests:assign')) {
    return 'مفتاح API لا يملك صلاحية تعيين الفنيين (requests:assign)';
  }
  return caller.companyId ? null : 'مفتاح API غير مرتبط بشركة';
}

/** الفروع التي يراها المتصل: كلها للإدارة العامة، فروع شركته لمن له شركة، ولا شيء لغيرهم. */
export function branchScope(
  caller: BotCallerAccess,
): { denied: string } | { companyId: string | null; branchId: string | null } {
  if (caller.isGlobalStaff) return { companyId: null, branchId: null };
  if ((caller.isStaff || caller.isApiConsumer) && caller.companyId) {
    return { companyId: caller.companyId, branchId: caller.isApiConsumer ? caller.branchId : null };
  }
  return { denied: 'بيانات الفروع متاحة فقط لحساب أو مفتاح مرتبط بشركة' };
}
