import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.3';
import { corsHeaders } from '../_shared/cors.ts';
import { rateLimit } from '../_shared/rateLimiter.ts';
import { propertyQrSigningSecret } from '../_shared/property-qr-token.ts';
import { resolvePublicRouting, UUID_RE } from './routing.ts';

/**
 * Public endpoint for submitting maintenance requests.
 * Supports two modes:
 * 1. QR mode: property_id plus the signed qr_token printed with the property link
 * 2. Direct mode: the visitor states a branch (and optionally a company) in words
 *
 * Security: input validation, no auth required. A visitor's statement is a claim,
 * not proof: no company or branch is looked up by name, a property is linked only
 * with a valid signed token, and everything else lands in the general intake queue
 * for staff to route. The response is the same whether or not anything matched.
 * This adapter never assigns technicians and never trusts a client-supplied channel.
 */

interface RequestMetadata {
  company_name?: string;
  form_type?: 'general' | 'urgent' | 'periodic';
  stops_work?: string;
  contact_time?: string;
  preferred_date?: string;
  time_slot?: string;
  issue_date?: string;
}

interface RequestBody {
  property_id?: string;
  /** رمز QR الموقّع المطبوع مع رابط العقار؛ بدونه لا يُربط الطلب بالعقار. */
  qr_token?: string;
  client_name?: string;
  client_phone?: string;
  client_email?: string;
  branch_name?: string;
  service_type: string;
  priority?: string;
  description?: string;
  notes?: string;
  images?: string[];
  metadata?: RequestMetadata;
  location?: string;
  latitude?: number;
  longitude?: number;
  route_info?: {
    distance?: string;
    duration?: string;
    distance_value?: number;
    duration_value?: number;
    eta?: string;
  };
}

const SERVICE_LABELS: Record<string, { ar: string; en: string }> = {
  plumbing: { ar: 'سباكة', en: 'Plumbing' },
  electrical: { ar: 'كهرباء', en: 'Electrical' },
  ac: { ar: 'تكييف', en: 'AC' },
  carpentry: { ar: 'نجارة', en: 'Carpentry' },
  metalwork: { ar: 'حدادة', en: 'Metalwork' },
  painting: { ar: 'دهانات', en: 'Painting' },
  cleaning: { ar: 'تنظيف', en: 'Cleaning' },
  other: { ar: 'أخرى', en: 'Other' },
};

const SERVICE_ALIASES: Record<string, string> = {
  hvac: 'ac',
  facades: 'other',
  power_outage: 'electrical',
  water_leak: 'plumbing',
  ac_failure: 'ac',
  glass_break: 'other',
  sign_issue: 'electrical',
  door_lock: 'carpentry',
  smoke: 'other',
  full_inspection: 'other',
  electrical_periodic: 'electrical',
  ac_periodic: 'ac',
  plumbing_periodic: 'plumbing',
  painting_periodic: 'painting',
  facade_periodic: 'other',
};

const VALID_SERVICES = Object.keys(SERVICE_LABELS);
const VALID_PRIORITIES = ['high', 'medium', 'low'];

function safeMetadata(metadata: RequestMetadata | undefined): RequestMetadata {
  if (!metadata || typeof metadata !== 'object') return {};
  return {
    company_name: metadata.company_name?.toString().trim().slice(0, 120),
    form_type: ['general', 'urgent', 'periodic'].includes(metadata.form_type || '')
      ? metadata.form_type
      : undefined,
    stops_work: metadata.stops_work?.toString().trim().slice(0, 20),
    contact_time: metadata.contact_time?.toString().trim().slice(0, 20),
    preferred_date: metadata.preferred_date?.toString().trim().slice(0, 20),
    time_slot: metadata.time_slot?.toString().trim().slice(0, 30),
    issue_date: metadata.issue_date?.toString().trim().slice(0, 20),
  };
}

function sanitizeLookup(value: string | undefined, maxLength = 120): string {
  return (value || '')
    .trim()
    .replace(/[<>"';%_]/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, maxLength);
}

function jsonResponse(status: number, payload: Record<string, unknown>): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  if (req.method !== 'POST') {
    return jsonResponse(405, { error: 'Method not allowed' });
  }

  try {
    const clientIP = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      req.headers.get('cf-connecting-ip') || 'unknown';

    const isAllowed = rateLimit(`submit_${clientIP}`, { windowMs: 60_000, maxRequests: 5 });
    if (!isAllowed) {
      return new Response(
        JSON.stringify({ error: 'Too many requests', message_ar: 'يرجى الانتظار قبل المحاولة مرة أخرى' }),
        {
          status: 429,
          headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Retry-After': '60' },
        },
      );
    }

    const body: RequestBody = await req.json();
    const originalServiceType = body.service_type?.trim().toLowerCase() || '';
    const serviceType = SERVICE_ALIASES[originalServiceType] || originalServiceType;

    if (!serviceType || !VALID_SERVICES.includes(serviceType)) {
      return jsonResponse(400, {
        error: 'Invalid service type',
        message_ar: 'نوع الخدمة غير صحيح',
      });
    }

    const sanitizedName = body.client_name?.trim().replace(/[<>"';]/g, '').slice(0, 100) || '';
    const sanitizedPhone = body.client_phone?.replace(/[^\d+]/g, '').slice(0, 15) || '';
    const sanitizedEmail = body.client_email?.trim().toLowerCase().slice(0, 100) || '';
    const sanitizedNotes = (body.description || body.notes || '').trim().slice(0, 500);
    const priority = VALID_PRIORITIES.includes(body.priority || '') ? body.priority! : 'medium';
    const channel = body.property_id ? 'qr_guest' : 'public_form';
    const sanitizedLocation = body.location?.toString().trim().slice(0, 200) || '';
    const sanitizedBranchName = sanitizeLookup(body.branch_name);
    const submittedMetadata = safeMetadata(body.metadata);
    const sanitizedCompanyName = sanitizeLookup(submittedMetadata.company_name);
    const latNum = typeof body.latitude === 'number' ? body.latitude : Number(body.latitude);
    const lngNum = typeof body.longitude === 'number' ? body.longitude : Number(body.longitude);
    const hasGeo = Number.isFinite(latNum) && Number.isFinite(lngNum) &&
      latNum >= -90 && latNum <= 90 && lngNum >= -180 && lngNum <= 180;

    if (!body.property_id && !sanitizedName) {
      return jsonResponse(400, {
        error: 'Client name is required',
        message_ar: 'اسم مقدم الطلب مطلوب',
      });
    }

    if (!body.property_id && !sanitizedBranchName) {
      return jsonResponse(400, {
        error: 'Branch name is required',
        message_ar: 'اسم الفرع مطلوب لتوجيه الطلب بشكل صحيح',
      });
    }

    if (sanitizedPhone.length < 8) {
      return jsonResponse(400, {
        error: 'Phone number is required',
        message_ar: 'رقم الهاتف مطلوب (8 أرقام على الأقل) لمتابعة طلبك',
      });
    }

    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
      { auth: { persistSession: false, autoRefreshToken: false } },
    );

    if (body.property_id && !UUID_RE.test(String(body.property_id))) {
      return jsonResponse(400, {
        error: 'Invalid property ID',
        message_ar: 'معرف العقار غير صحيح',
      });
    }

    // ما يكتبه الزائر ادعاء لا إثبات: لا بحث بالاسم عن شركة أو فرع، والعقار يُربط برمز QR موقّع فقط.
    const routing = await resolvePublicRouting(
      {
        propertyId: body.property_id,
        qrToken: typeof body.qr_token === 'string' ? body.qr_token.trim().slice(0, 64) : undefined,
        statedBranchName: sanitizedBranchName || undefined,
        statedCompanyName: sanitizedCompanyName || undefined,
      },
      {
        signingSecret: propertyQrSigningSecret(),
        loadProperty: async (propertyId) => {
          const { data } = await supabaseAdmin
            .from('properties')
            .select('id, name, address, company_id, qr_token_version')
            .eq('id', propertyId)
            .maybeSingle();
          return data;
        },
      },
    );

    const serviceLabel = SERVICE_LABELS[serviceType] || { ar: serviceType, en: serviceType };

    const { data: gatewayResult, error: gatewayError } = await supabaseAdmin.functions.invoke('api', {
      body: {
        channel,
        client_name: sanitizedName || 'زائر',
        client_phone: sanitizedPhone,
        client_email: sanitizedEmail || undefined,
        service_type: serviceType,
        priority,
        description: [sanitizedNotes || `طلب صيانة ${serviceLabel.ar}`, routing.staffNote].filter(Boolean).join('\n\n'),
        location: sanitizedLocation || routing.propertyAddress || sanitizedBranchName || undefined,
        property_id: routing.propertyId,
        company_id: routing.companyId,
        images: body.images,
        latitude: hasGeo ? latNum : undefined,
        longitude: hasGeo ? lngNum : undefined,
        source_id: routing.propertyId,
        source_metadata: {
          ...routing.metadata,
          original_service_type: originalServiceType,
          normalized_service_type: serviceType,
          ...submittedMetadata,
          map_intake: hasGeo
            ? {
                has_geo: true,
                route: body.route_info && typeof body.route_info === 'object'
                  ? {
                      distance: String(body.route_info.distance || '').slice(0, 32) || null,
                      duration: String(body.route_info.duration || '').slice(0, 32) || null,
                      distance_value: Number.isFinite(Number(body.route_info.distance_value))
                        ? Number(body.route_info.distance_value)
                        : null,
                      duration_value: Number.isFinite(Number(body.route_info.duration_value))
                        ? Number(body.route_info.duration_value)
                        : null,
                      eta: typeof body.route_info.eta === 'string'
                        ? body.route_info.eta.slice(0, 64)
                        : null,
                    }
                  : null,
              }
            : undefined,
        },
      },
    });

    if (gatewayError || !gatewayResult?.success) {
      console.error('Gateway error:', gatewayError || gatewayResult);
      return jsonResponse(500, {
        error: 'Failed to create request',
        message_ar: 'فشل في إنشاء الطلب',
      });
    }

    console.log(`✅ Public request → Gateway → ${gatewayResult.request_number} | Channel: ${channel}`);

    return jsonResponse(201, {
      success: true,
      request_id: gatewayResult.request_id,
      request_number: gatewayResult.request_number,
      message_ar: `تم إرسال طلبك بنجاح! رقم الطلب: ${gatewayResult.request_number}`,
      message_en: `Request submitted successfully! Request #: ${gatewayResult.request_number}`,
      track_url: `/track/${gatewayResult.request_id}`,
    });
  } catch (error) {
    console.error('Unexpected error:', error);
    return jsonResponse(500, {
      error: 'Internal server error',
      message_ar: 'حدث خطأ غير متوقع',
    });
  }
});
