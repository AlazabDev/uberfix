import { verifyPropertyQrToken } from '../_shared/property-qr-token.ts';

/**
 * توجيه الطلبات العامة.
 *
 * الزائر غير معرّف، فما يكتبه (اسم شركة، اسم فرع، معرّف عقار) ادعاء لا إثبات:
 * - لا يُبحث عن الشركة أو الفرع بالاسم، فلا يكشف الرد وجود سجل خاص من عدمه.
 * - يُربط الطلب بالعقار فقط إذا حمل رمز QR موقّعًا صالحًا لإصدار العقار الحالي.
 * - كل ما عدا ذلك يذهب إلى قائمة الاستقبال العامة مع ما كتبه الزائر ليوجّهه الفريق.
 * الناتج له الشكل نفسه في كل الحالات.
 */

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PropertyRow {
  id: string;
  name: string | null;
  address: string | null;
  company_id: string | null;
  qr_token_version: number | null;
}

export interface RoutingInput {
  propertyId?: string;
  qrToken?: string;
  statedBranchName?: string;
  statedCompanyName?: string;
}

export interface RoutingDeps {
  signingSecret: string;
  loadProperty: (propertyId: string) => Promise<PropertyRow | null>;
}

export interface Routing {
  /** معرّف العقار المثبت برمز موقّع؛ غير ذلك لا يُربط الطلب بأي عقار. */
  propertyId?: string;
  /** شركة العقار المثبت؛ غير ذلك تختار البوابة قائمة الاستقبال العامة. */
  companyId?: string;
  propertyName?: string;
  propertyAddress?: string;
  propertyVerified: boolean;
  /** سطور يقرؤها الفريق فقط، مبنية مما كتبه الزائر نفسه. */
  staffNote: string;
  metadata: Record<string, unknown>;
}

export async function resolvePublicRouting(input: RoutingInput, deps: RoutingDeps): Promise<Routing> {
  const claimedPropertyId = input.propertyId && UUID_RE.test(input.propertyId) ? input.propertyId : undefined;
  const lines: string[] = [];
  let property: PropertyRow | null = null;

  if (claimedPropertyId && input.qrToken && deps.signingSecret) {
    const row = await deps.loadProperty(claimedPropertyId);
    if (
      row &&
      await verifyPropertyQrToken(claimedPropertyId, input.qrToken, deps.signingSecret, Number(row.qr_token_version) || 1)
    ) {
      property = row;
    }
  }

  if (claimedPropertyId && !property) {
    lines.push(`عقار مذكور دون رمز QR موقّع (يحتاج تأكيد الفريق): ${claimedPropertyId}`);
  }
  if (input.statedCompanyName) lines.push(`الشركة كما كتبها مقدم الطلب: ${input.statedCompanyName}`);
  if (input.statedBranchName) lines.push(`الفرع كما كتبه مقدم الطلب: ${input.statedBranchName}`);

  return {
    propertyId: property?.id,
    companyId: property?.company_id || undefined,
    propertyName: property?.name || undefined,
    propertyAddress: property?.address || undefined,
    propertyVerified: !!property,
    staffNote: lines.join('\n'),
    metadata: {
      submission_mode: claimedPropertyId ? 'qr' : 'direct',
      property_verified: !!property,
      claimed_property_id: claimedPropertyId && !property ? claimedPropertyId : undefined,
      property_name: property?.name || undefined,
      stated_company_name: input.statedCompanyName || undefined,
      stated_branch_name: input.statedBranchName || undefined,
    },
  };
}
