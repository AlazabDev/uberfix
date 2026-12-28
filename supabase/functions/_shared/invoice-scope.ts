// نطاق الفواتير: الأدوار المالية العامة تشمل كل الفواتير،
// وغيرها محصور في فواتير شركته أو الفواتير التي أنشأها بنفسه.
export const FINANCE_WIDE_ROLES = ['admin', 'owner', 'finance', 'accounting'];

export function isFinanceWide(roles: string[]): boolean {
  return roles.some((role) => FINANCE_WIDE_ROLES.includes(role));
}

export function inInvoiceScope(
  caller: { userId: string; companyId: string | null },
  invoice: { createdBy: string | null; companyId: string | null },
): boolean {
  if (invoice.createdBy && invoice.createdBy === caller.userId) return true;
  return !!caller.companyId && !!invoice.companyId && caller.companyId === invoice.companyId;
}
