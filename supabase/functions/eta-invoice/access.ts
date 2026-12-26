// من يحق له تقديم فاتورة للجهة الضريبية أو الاستعلام عنها.
// الصلاحية المالية العامة (مالك/إداري/مالية/محاسبة) تشمل كل الفواتير؛
// المدير محصور في فواتير شركته أو الفواتير التي أنشأها بنفسه.

export const FINANCE_WIDE_ROLES = ["admin", "owner", "finance", "accounting"] as const;
export const ETA_ALLOWED_ROLES = [...FINANCE_WIDE_ROLES, "manager"] as const;

export interface EtaCaller {
  userId: string;
  roles: string[];
  /** شركة المتصل كما هي محفوظة في ملفه، لا كما يرسلها. */
  companyId: string | null;
}

export interface EtaInvoiceScope {
  createdBy: string | null;
  /** شركة طلب الصيانة المرتبط بالفاتورة. */
  companyId: string | null;
}

export function hasEtaRole(roles: string[]): boolean {
  return roles.some((role) => (ETA_ALLOWED_ROLES as readonly string[]).includes(role));
}

export function canActOnInvoice(caller: EtaCaller, invoice: EtaInvoiceScope): boolean {
  if (caller.roles.some((role) => (FINANCE_WIDE_ROLES as readonly string[]).includes(role))) {
    return true;
  }
  if (!caller.roles.includes("manager")) return false;
  if (invoice.createdBy && invoice.createdBy === caller.userId) return true;
  return !!caller.companyId && !!invoice.companyId && caller.companyId === invoice.companyId;
}
