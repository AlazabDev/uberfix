import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.3';
import { corsHeaders } from '../_shared/cors.ts';
import { rateLimit } from '../_shared/rateLimiter.ts';
import { createPropertyQrToken, verifyPropertyQrToken } from '../_shared/property-qr-token.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

async function issueQrToken(propertyId: string, authorization: string | null, rotate = false) {
  const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
  const url = Deno.env.get('SUPABASE_URL') ?? '';
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  const signingSecret = Deno.env.get('UBERFIX_GATEWAY_JWT_SECRET') ?? '';
  if (!token || !url || !anonKey || !serviceKey) return json({ error: 'Unauthorized' }, 401);
  if (!UUID_RE.test(propertyId)) return json({ error: 'Invalid property ID format' }, 400);
  if (!signingSecret) return json({ error: 'QR signing is unavailable' }, 503);

  const callerClient = createClient(url, anonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: authData, error: authError } = await callerClient.auth.getUser(token);
  const user = authData.user;
  if (authError || !user) return json({ error: 'Unauthorized' }, 401);

  const admin = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const [{ data: roleRows }, { data: profile }, { data: property }] = await Promise.all([
    admin.from('user_roles').select('role').eq('user_id', user.id),
    admin.from('profiles').select('company_id').eq('id', user.id).maybeSingle(),
    admin.from('properties').select('id, company_id, created_by, manager_id, qr_token_version').eq('id', propertyId).maybeSingle(),
  ]);

  if (!property) return json({ error: 'Property not found' }, 404);
  const roles = new Set((roleRows ?? []).map((row: { role: string }) => row.role));
  const isGlobalStaff = roles.has('admin') || roles.has('owner');
  const isStaff = isGlobalStaff || ['manager', 'staff', 'dispatcher', 'engineering'].some((role) => roles.has(role));
  const ownsProperty = property.created_by === user.id || property.manager_id === user.id;
  const companyMatches = !!profile?.company_id && profile.company_id === property.company_id;

  if (!isStaff || (!isGlobalStaff && !ownsProperty && !companyMatches)) {
    return json({ error: 'Forbidden' }, 403);
  }

  let version = Number(property.qr_token_version) || 1;
  if (rotate) {
    // إبطال الرموز السابقة: يرفع إصدار رمز العقار، فتتوقف كل الرموز الصادرة قبله عن عرض بياناته.
    const canRotate = isGlobalStaff || (roles.has('manager') && (ownsProperty || companyMatches));
    if (!canRotate) return json({ error: 'Forbidden' }, 403);
    const { data: rotated, error: rotateError } = await admin
      .from('properties')
      .update({ qr_token_version: version + 1 })
      .eq('id', propertyId)
      .eq('qr_token_version', version)
      .select('qr_token_version')
      .maybeSingle();
    if (rotateError || !rotated) return json({ error: 'Unable to revoke previous QR codes' }, 409);
    version = Number(rotated.qr_token_version);
    void admin.from('audit_logs').insert({
      user_id: user.id,
      action: 'QR_TOKENS_REVOKED',
      table_name: 'properties',
      record_id: propertyId,
      new_values: { qr_token_version: version },
    });
  }

  const qrToken = await createPropertyQrToken(propertyId, signingSecret, version);
  return json({ token: qrToken, version });
}

/**
 * Public endpoint for QR code property lookup
 * This is intentionally public but with restrictions:
 * 1. Rate limiting by IP
 * 2. Only returns safe, non-sensitive property data
 * 3. Logs access for monitoring
 */

Deno.serve(async (req) => {
  // Handle CORS
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (!['GET', 'POST'].includes(req.method)) return json({ error: 'Method not allowed' }, 405);

  try {
    const url = new URL(req.url);
    let body: Record<string, unknown> = {};
    if (req.method === 'POST') {
      body = await req.json().catch(() => ({}));
    }
    const propertyId = String(body.propertyId ?? body.property_id ?? url.searchParams.get('propertyId') ?? '');

    if (body.action === 'create_qr_token') {
      return await issueQrToken(propertyId, req.headers.get('Authorization'));
    }
    if (body.action === 'revoke_qr_tokens') {
      return await issueQrToken(propertyId, req.headers.get('Authorization'), true);
    }
    if (!UUID_RE.test(propertyId)) return json({ error: 'Invalid property ID format' }, 400);

    const clientIP = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
      || req.headers.get('cf-connecting-ip')
      || 'unknown';
    if (!rateLimit(`qr_${clientIP}`, { windowMs: 60000, maxRequests: 10 })) {
      return new Response(JSON.stringify({ error: 'Too many requests', message: 'يرجى الانتظار قبل المحاولة مرة أخرى' }), {
        status: 429,
        headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Retry-After': '60' },
      });
    }

    const qrToken = String(body.token ?? url.searchParams.get('token') ?? '');
    if (!qrToken) {
      // Old printed codes remain usable for submitting a request, without revealing property data.
      return json({ property: { id: propertyId, name: 'العقار المرتبط برمز QR', address: 'يرجى تحديد العنوان مع العميل', type: 'property' } });
    }

    const signingSecret = Deno.env.get('UBERFIX_GATEWAY_JWT_SECRET') ?? '';
    if (!signingSecret) {
      return json({ error: 'Invalid property QR code' }, 403);
    }

    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
      { auth: { persistSession: false, autoRefreshToken: false } },
    );
    const { data: property, error } = await supabaseAdmin
      .from('properties')
      .select('id, name, address, type, qr_token_version, city_id, district_id, cities:city_id(id, name_ar), districts:district_id(id, name_ar)')
      .eq('id', propertyId)
      .maybeSingle();

    if (error) {
      console.error('Error fetching property:', error);
      return json({ error: 'Failed to fetch property' }, 500);
    }
    // الرمز يُتحقق منه مقابل الإصدار الحالي للعقار؛ رمز صدر قبل الإبطال لم يعد يعرض بياناته.
    if (!property || !await verifyPropertyQrToken(propertyId, qrToken, signingSecret, Number(property.qr_token_version) || 1)) {
      return json({ error: 'Invalid property QR code' }, 403);
    }

    void supabaseAdmin.from('audit_logs').insert({
      action: 'QR_PROPERTY_LOOKUP',
      table_name: 'properties',
      record_id: propertyId,
      new_values: { ip: clientIP, timestamp: new Date().toISOString() },
    });

    const cityName = Array.isArray(property.cities)
      ? property.cities[0]?.name_ar
      : (property.cities as { name_ar?: string } | null)?.name_ar;
    const districtName = Array.isArray(property.districts)
      ? property.districts[0]?.name_ar
      : (property.districts as { name_ar?: string } | null)?.name_ar;

    return json({
      property: {
        id: property.id,
        name: property.name,
        address: property.address,
        type: property.type,
        city: cityName,
        district: districtName,
      },
    });
  } catch (error) {
    console.error('Unexpected error in get-property-for-qr:', error);
    return json({ error: 'Internal server error' }, 500);
  }
});
