import { canChooseRouting, isTrustedServerCaller, stripUntrustedRouting } from './request-routing.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.3';
import { corsHeaders } from '../cors.ts';
import { rateLimit, createRateLimitResponse } from '../rateLimiter.ts';
import { verifyGatewayToken, hasScope, type GatewayTokenPayload } from '../jwt-gateway.ts';
import { hashRequest, checkIdempotency, reserveIdempotency, storeIdempotentResponse } from '../idempotency.ts';
import { cacheIncr } from '../redis.ts';

/**
 * 🌐 Unified Maintenance Gateway (API Gateway)
 * 
 * نقطة الدخول الموحدة لجميع طلبات الصيانة من كافة القنوات:
 * - whatsapp_flow: من تدفقات واتساب
 * - jotform: من نماذج JotForm
 * - public_form: من النموذج العام على الموقع
 * - qr_guest: من مسح QR Code
 * - facebook_lead: من إعلانات فيسبوك
 * - phone: من المكالمات الهاتفية
 * - internal: من لوحة التحكم الداخلية
 * - whatsapp_chat: من محادثات واتساب المباشرة
 * - api: من مواقع خارجية عبر API Key
 * 
 * يضمن هذا الـ Gateway:
 * 1. توحيد بنية البيانات من جميع المصادر
 * 2. تطبيق قواعد التحقق والتطهير الموحدة
 * 3. إنشاء رقم طلب موحد (MR-...)
 * 4. تسجيل مصدر القناة في audit_logs
 * 5. إرسال إشعارات موحدة
 * 6. مصادقة API Key للمستهلكين الخارجيين
 */

// ─── Types ───────────────────────────────────────────────────────────

type Channel = 
  | 'whatsapp_flow' | 'jotform' | 'public_form' | 'qr_guest' 
  | 'facebook_lead' | 'phone' | 'internal' | 'whatsapp_chat'
  | 'email' | 'api' | 'bot_gateway';

interface GatewayRequest {
  channel: Channel;
  // Optional action — defaults to 'create_request' for backward compatibility.
  // Supported actions: 'create_request' | 'transition_stage' | 'get_status' | 'cancel' | 'add_note'
  action?: 'create_request' | 'transition_stage' | 'get_status' | 'cancel' | 'add_note';
  // Used by transition_stage / get_status / cancel / add_note
  request_id?: string;
  request_number?: string;
  to_stage?: string;
  // Required (1-5) when closing a request.
  rating?: number;
  feedback?: string;
  reason?: string;
  note?: string;
  client_name: string;
  client_phone?: string;
  client_email?: string;
  service_type?: string;
  priority?: string;
  description?: string;
  location?: string;
  branch_id?: string;
  branch_name?: string;
  company_id?: string;
  property_id?: string;
  source_id?: string;
  preventive_run_id?: string;
  source_metadata?: Record<string, unknown>;
  images?: string[];
  // Geo + technician assignment (Phase 1 — map-driven intake)
  latitude?: number;
  longitude?: number;
  assigned_technician_id?: string;
}

interface GatewayResponse {
  success: boolean;
  request_id: string;
  request_number: string;
  track_url: string;
  channel: string;
  created_at: string;
}

interface ApiConsumer {
  id: string;
  name: string;
  channel: string;
  is_active: boolean;
  rate_limit_per_minute: number;
  allowed_origins: string[];
  company_id: string | null;
  branch_id: string | null;
  scopes?: string[];
  storage_target?: string;
  metadata?: Record<string, unknown>;
  total_requests?: number;
}

// ─── Constants ───────────────────────────────────────────────────────

const VALID_CHANNELS: Channel[] = [
  'whatsapp_flow', 'jotform', 'public_form', 'qr_guest',
  'facebook_lead', 'phone', 'internal', 'whatsapp_chat',
  'email', 'api', 'bot_gateway',
];

const SERVICE_MAP: Record<string, string> = {
  'سباكة': 'plumbing', 'plumbing': 'plumbing',
  'كهرباء': 'electrical', 'electrical': 'electrical',
  'تكييف': 'ac', 'ac': 'ac', 'تبريد': 'ac', 'hvac': 'ac',
  'نجارة': 'carpentry', 'carpentry': 'carpentry',
  'حدادة': 'metalwork', 'metalwork': 'metalwork',
  'دهانات': 'painting', 'painting': 'painting',
  'تنظيف': 'cleaning', 'cleaning': 'cleaning',
  'أخرى': 'other', 'other': 'other', 'general': 'other',
};

const SERVICE_LABELS: Record<string, string> = {
  plumbing: 'سباكة', electrical: 'كهرباء', ac: 'تكييف',
  carpentry: 'نجارة', metalwork: 'حدادة', painting: 'دهانات',
  cleaning: 'تنظيف', other: 'أخرى',
};

const VALID_PRIORITIES = ['high', 'medium', 'low'];

// Channels that require API key authentication
const API_KEY_CHANNELS: Channel[] = ['api'];

// OAuth2 Bearer token is acceptable for these channels
const OAUTH_CHANNELS: Channel[] = ['api', 'bot_gateway'];

// Channels called internally by other edge functions (trusted)
const INTERNAL_CHANNELS: Channel[] = [
  'whatsapp_flow', 'jotform', 'public_form', 'qr_guest',
  'facebook_lead', 'phone', 'internal', 'whatsapp_chat', 'email', 'bot_gateway',
];

// ─── Helpers ─────────────────────────────────────────────────────────

function sanitize(input: string | undefined, maxLen: number): string {
  if (!input) return '';
  return input.trim().replace(/[<>"';]/g, '').slice(0, maxLen);
}

function sanitizePhone(phone: string | undefined): string {
  if (!phone) return '';
  return phone.replace(/[^\d+]/g, '').slice(0, 15);
}

function normalizeServiceType(raw: string | undefined): string {
  if (!raw) return 'other';
  const key = raw.toLowerCase().trim();
  return SERVICE_MAP[key] || 'other';
}

function normalizePriority(raw: string | undefined): string {
  if (!raw) return 'medium';
  const p = raw.toLowerCase().trim();
  if (p.includes('عاجل') || p === 'urgent' || p === 'high') return 'high';
  if (p.includes('متوسط') || p === 'medium') return 'medium';
  if (p.includes('عادي') || p === 'normal' || p === 'low') return 'low';
  return VALID_PRIORITIES.includes(p) ? p : 'medium';
}

/** الصلاحية المطلوبة لكل إجراء — مصدر واحد للحقيقة لمفاتيح API وتوكنات OAuth. */
const ACTION_SCOPES: Record<string, string> = {
  create_request: 'requests:write',
  get_status: 'requests:read',
  transition_stage: 'workflow:transition',
  cancel: 'workflow:cancel',
  add_note: 'requests:write',
};

function requiredScopeFor(action: string): string {
  return ACTION_SCOPES[action] ?? 'requests:write';
}

function errorResponse(message: string, messageAr: string, status: number, extra?: Record<string, unknown>) {
  return new Response(
    JSON.stringify({ error: message, message_ar: messageAr, ...extra }),
    { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
  );
}

// ─── API Key Authentication ──────────────────────────────────────────

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function authenticateApiKey(
  req: Request,
  supabaseAdmin: any
): Promise<{ consumer: ApiConsumer | null; error: Response | null }> {
  const apiKey = req.headers.get('x-api-key') || req.headers.get('authorization')?.replace('Bearer ', '');
  
  if (!apiKey) {
    return {
      consumer: null,
      error: errorResponse(
        'API key required',
        'مفتاح API مطلوب. أرسل المفتاح في الهيدر x-api-key',
        401
      ),
    };
  }

  // المفاتيح تُخزَّن كـ sha256 (fn_create_api_consumer)، فنطابق البصمة لا النص الخام.
  const apiKeyHash = await sha256Hex(apiKey);

  const { data: consumer, error } = await supabaseAdmin
    .from('api_consumers')
    .select('id, name, channel, is_active, rate_limit_per_minute, allowed_origins, company_id, branch_id, scopes, storage_target, metadata, total_requests')
    .or(`api_key_hash.eq.${apiKeyHash},api_key.eq.${apiKeyHash}`)
    .eq('is_active', true)
    .maybeSingle();

  if (error || !consumer) {
    return {
      consumer: null,
      error: errorResponse(
        'Invalid or inactive API key',
        'مفتاح API غير صالح أو معطل',
        403
      ),
    };
  }

  // Update last_used_at and total_requests
  supabaseAdmin
    .from('api_consumers')
    .update({ last_used_at: new Date().toISOString(), total_requests: (consumer.total_requests ?? 0) + 1 })
    .eq('id', consumer.id)
    .then(() => {});

  // Check origin if allowed_origins is set
  const origin = req.headers.get('origin');
  if (consumer.allowed_origins?.length > 0 && origin) {
    if (!consumer.allowed_origins.includes(origin) && !consumer.allowed_origins.includes('*')) {
      return {
        consumer: null,
        error: errorResponse('Origin not allowed', 'النطاق غير مسموح به', 403),
      };
    }
  }

  return { consumer: consumer as ApiConsumer, error: null };
}

// ─── OAuth2 Bearer Authentication ────────────────────────────────────

async function authenticateOAuthBearer(
  req: Request,
  supabaseAdmin: any
): Promise<{ consumer: ApiConsumer | null; payload: GatewayTokenPayload | null; error: Response | null }> {
  // لو أُرسل x-api-key فالمصادقة تتم بالمفتاح، ونتجاهل هيدر Authorization
  // (لأن استدعاءات Supabase تُرسل مفتاح anon في Authorization إلزاميًا).
  if (req.headers.get('x-api-key') || req.headers.get('X-API-Key')) {
    return { consumer: null, payload: null, error: null };
  }
  const auth = req.headers.get('authorization') ?? '';
  if (!auth.toLowerCase().startsWith('bearer ')) {
    return { consumer: null, payload: null, error: null };
  }
  const token = auth.slice(7).trim();
  // Heuristic: gateway tokens are JWTs (3 segments). Plain api keys go through authenticateApiKey.
  if (token.split('.').length !== 3) {
    return { consumer: null, payload: null, error: null };
  }
  const payload = await verifyGatewayToken(token);
  if (!payload) {
    return {
      consumer: null,
      payload: null,
      error: errorResponse('Invalid or expired token', 'توكن غير صالح أو منتهي', 401),
    };
  }
  const { data: consumer } = await supabaseAdmin
    .from('api_consumers')
    .select('id, name, channel, is_active, rate_limit_per_minute, allowed_origins, company_id, branch_id, scopes, storage_target, metadata, total_requests, last_rotated_at')
    .eq('id', payload.sub)
    .eq('is_active', true)
    .maybeSingle();

  if (!consumer) {
    return {
      consumer: null,
      payload: null,
      error: errorResponse('Client disabled', 'تم تعطيل العميل', 403),
    };
  }
  // توكن صدر قبل آخر تدوير للسر أو المفتاح يُرفض فورًا ولا ينتظر انتهاء صلاحيته.
  const rotatedAt = consumer.last_rotated_at ? Math.floor(Date.parse(consumer.last_rotated_at) / 1000) : 0;
  if (rotatedAt && (typeof payload.iat !== 'number' || payload.iat < rotatedAt - 5)) {
    return {
      consumer: null,
      payload: null,
      error: errorResponse(
        'Token was issued before the last credential rotation',
        'صدر هذا التوكن قبل آخر تدوير لبيانات الدخول؛ اطلب توكنًا جديدًا',
        401,
      ),
    };
  }
  return { consumer: consumer as ApiConsumer, payload, error: null };
}

// ─── Request Processing ─────────────────────────────────────────────

async function resolveCompanyBranch(
  supabaseAdmin: any,
  body: GatewayRequest,
  consumer: ApiConsumer | null
): Promise<{ companyId: string; branchId: string; error: Response | null }> {
  // Priority: consumer defaults > body params > property lookup > system defaults
  let companyId = consumer?.company_id || body.company_id || '';
  let branchId = consumer?.branch_id || body.branch_id || '';

  // If property_id provided, get company/branch from property
  if (body.property_id) {
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (uuidRegex.test(body.property_id)) {
      const { data: property } = await supabaseAdmin
        .from('properties')
        .select('company_id')
        .eq('id', body.property_id)
        .maybeSingle();

      if (property?.company_id) companyId = companyId || property.company_id;
    }
  }

  // شركة معروفة بلا فرع: اختر أقدم فروعها هي، لا فرع شركة أخرى.
  if (companyId && !branchId) {
    const { data: ownBranch } = await supabaseAdmin
      .from('branches')
      .select('id')
      .eq('company_id', companyId)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle();
    if (ownBranch?.id) branchId = ownBranch.id;
    else companyId = '';
  }

  // If still no company/branch, resolve from defaults
  if (!companyId || !branchId) {
    const { data: defaultOrg } = await supabaseAdmin
      .from('companies')
      .select('id, branches(id, name)')
      .limit(1)
      .maybeSingle();

    if (!defaultOrg) {
      return {
        companyId: '', branchId: '',
        error: errorResponse('No company configured', 'لم يتم إعداد الشركة', 500),
      };
    }

    companyId = companyId || defaultOrg.id;
    const branches = (defaultOrg as any).branches as Array<{ id: string; name: string }>;

    if (!branchId && branches?.length) {
      if (body.branch_name) {
        const match = branches.find(b => 
          b.name.includes(body.branch_name!) || body.branch_name!.includes(b.name)
        );
        branchId = match?.id || branches[0].id;
      } else {
        branchId = branches[0].id;
      }
    }

    if (!branchId) {
      return {
        companyId: '', branchId: '',
        error: errorResponse('No branch available', 'لا يوجد فرع متاح', 500),
      };
    }
  }

  return { companyId, branchId, error: null };
}

async function uploadImages(
  supabaseAdmin: any,
  requestId: string,
  images: string[]
): Promise<number> {
  let uploadedImages = 0;
  for (let i = 0; i < Math.min(images.length, 5); i++) {
    try {
      const base64Data = images[i];
      if (typeof base64Data !== 'string' || base64Data.length > 7_000_000) continue;
      const match = base64Data.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/i);
      if (!match) continue;
      const mimeType = match[1].toLowerCase();
      const binaryData = Uint8Array.from(atob(match[2]), c => c.charCodeAt(0));
      if (binaryData.length === 0 || binaryData.length > 5 * 1024 * 1024) continue;
      const isJpeg = mimeType === 'image/jpeg' && binaryData[0] === 0xff && binaryData[1] === 0xd8 && binaryData[2] === 0xff;
      const isPng = mimeType === 'image/png' && binaryData.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((b, n) => binaryData[n] === b);
      const isWebp = mimeType === 'image/webp' && String.fromCharCode(...binaryData.slice(0, 4)) === 'RIFF' && String.fromCharCode(...binaryData.slice(8, 12)) === 'WEBP';
      if (!isJpeg && !isPng && !isWebp) continue;
      const ext = mimeType === 'image/jpeg' ? 'jpg' : mimeType === 'image/png' ? 'png' : 'webp';
      const fileName = `${requestId}/${Date.now()}-${i}.${ext}`;
      const { error: uploadError } = await supabaseAdmin.storage
        .from('maintenance-attachments')
        .upload(fileName, binaryData, { contentType: mimeType, upsert: false });
      if (!uploadError) uploadedImages++;
    } catch (imgError) {
      console.warn('Image upload failed:', imgError);
    }
  }
  return uploadedImages;
}

async function sendNotifications(
  supabaseAdmin: any,
  requestId: string,
  _requestNumber: string,
  _clientPhone: string,
  _serviceLabel: string,
  _channel: string
) {
  // Unified notification via send-maintenance-notification
  // This handles WhatsApp, Email, and in-app notifications in one call
  // DO NOT call send-whatsapp-meta directly here to avoid duplicate messages
  try {
    await supabaseAdmin.functions.invoke('send-maintenance-notification', {
      body: { request_id: requestId, event_type: 'request_created' }
    });
  } catch (notifErr) {
    console.warn('Notification failed:', notifErr);
  }
}

// ─── Auto-register customer from phone number ────────────────────────
// Ensures every client_phone that arrives via the gateway becomes a real
// auth user + profile row so the request can be attributed to a real
// user_id (client-XXX placeholder until they log in and update it).
async function ensureCustomerAccount(
  supabaseAdmin: any,
  rawPhone: string,
  providedName: string | null,
  providedEmail: string | null,
): Promise<string | null> {
  try {
    // Normalize to +20... via DB function (single source of truth)
    const { data: normRes } = await supabaseAdmin.rpc('normalize_eg_phone', { p: rawPhone });
    const phone = (normRes as string | null) || rawPhone;
    if (!phone || phone.length < 8) return null;

    // 1) Search auth.users for this phone
    const cleanPhone = phone.replace(/\+/g, '');
    const phoneEmail = `phone_${cleanPhone}@uberfix.local`;

    let userId: string | null = null;
    // Supabase Admin API is paginated; scanning just page 1 causes duplicate
    // accounts once the project exceeds 200 users.
    for (let page = 1; page <= 100; page++) {
      const { data: existingUsers, error: listError } =
        await supabaseAdmin.auth.admin.listUsers({ page, perPage: 200 });
      if (listError) {
        console.error('ensureCustomerAccount: listUsers failed:', listError);
        return null; // Never create a duplicate if identity lookup failed.
      }
      const users = existingUsers?.users ?? [];
      const found = users.find(
        (u: any) => u.email === phoneEmail || u.phone === phone || u.phone === cleanPhone,
      );
      if (found) { userId = found.id; break; }
      if (users.length < 200) break;
      if (page === 100) {
        console.error('ensureCustomerAccount: pagination limit reached');
        return null;
      }
    }

    // 2) Create auth user if missing
    if (!userId) {
      const tempPassword = crypto.randomUUID() + crypto.randomUUID();
      const { data: newUser, error: createErr } = await supabaseAdmin.auth.admin.createUser({
        email: phoneEmail,
        phone: phone,
        password: tempPassword,
        email_confirm: true,
        phone_confirm: true,
        user_metadata: {
          full_name: providedName || null,
          phone,
          role: 'customer',
          auth_method: 'auto_from_maintenance_request',
          is_placeholder: !providedName,
        },
      });
      if (createErr) {
        console.warn('ensureCustomerAccount: createUser failed:', createErr);
        return null;
      }
      userId = newUser.user.id;
    }

    if (!userId) return null;

    // 3) Upsert profile row (placeholder if no name)
    const { data: existingProfile } = await supabaseAdmin
      .from('profiles')
      .select('id, is_placeholder, full_name')
      .eq('auth_user_id', userId)
      .maybeSingle();

    if (!existingProfile) {
      let placeholderName = providedName;
      if (!placeholderName) {
        const { data: nameRes } = await supabaseAdmin.rpc('next_client_placeholder_name');
        placeholderName = (nameRes as string) || `client-${Date.now().toString().slice(-4)}`;
      }
      await supabaseAdmin.from('profiles').insert({
        id: userId,
        auth_user_id: userId,
        full_name: placeholderName,
        name: placeholderName,
        phone,
        email: providedEmail || phoneEmail,
        role: 'customer',
        is_placeholder: !providedName,
      });
    } else if (providedName && existingProfile.is_placeholder) {
      // If they later submit with a real name, upgrade the placeholder
      await supabaseAdmin
        .from('profiles')
        .update({ full_name: providedName, is_placeholder: false })
        .eq('id', existingProfile.id);
    }

    return userId;
  } catch (e) {
    console.warn('ensureCustomerAccount failed (non-fatal):', e);
    return null;
  }
}

// ─── Consumer-scoped Actions (transition / get_status / cancel / add_note) ─

async function resolveTargetRequest(
  supabaseAdmin: any,
  consumer: ApiConsumer,
  body: GatewayRequest
): Promise<{ row: any | null; error: Response | null }> {
  if (!body.request_id && !body.request_number) {
    return {
      row: null,
      error: errorResponse(
        'request_id or request_number is required',
        'مطلوب request_id أو request_number',
        400
      ),
    };
  }

  let q = supabaseAdmin
    .from('maintenance_requests')
    .select('id, request_number, status, workflow_stage, workflow_stage_v2, client_phone, client_email, client_name, created_via_consumer_id, created_at, updated_at')
    .limit(1);

  if (body.request_id) q = q.eq('id', body.request_id);
  else q = q.eq('request_number', body.request_number);

  const { data, error } = await q.maybeSingle();
  if (error || !data) {
    return {
      row: null,
      error: errorResponse('Request not found', 'الطلب غير موجود', 404),
    };
  }

  // Scope: this API key may only act on requests it created itself.
  if (data.created_via_consumer_id !== consumer.id) {
    return {
      row: null,
      error: errorResponse(
        'This API key cannot operate on requests it did not create',
        'هذا المفتاح لا يملك صلاحية على طلب لم ينشئه',
        403
      ),
    };
  }

  return { row: data, error: null };
}

async function handleConsumerAction(
  supabaseAdmin: any,
  consumer: ApiConsumer,
  action: string,
  body: GatewayRequest,
  clientIP: string,
  req: Request,
  startTime: number
): Promise<Response> {
  const scopes = consumer.scopes ?? [];
  const hasConsumerScope = (required: string) => scopes.includes('*') || scopes.includes(required);
  const requiredScope = requiredScopeFor(action);

  if (!hasConsumerScope(requiredScope)) {
    return errorResponse(
      'Insufficient scope',
      `المفتاح لا يملك الصلاحية المطلوبة: ${requiredScope}`,
      403,
      { required_scope: requiredScope },
    );
  }

  const { row, error } = await resolveTargetRequest(supabaseAdmin, consumer, body);
  if (error) return error;

  const delegatedActor = typeof consumer.metadata?.delegated_actor_id === 'string'
    ? consumer.metadata.delegated_actor_id
    : '';
  const actorId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(delegatedActor)
    ? delegatedActor
    : null;

  const logAction = async (status: number, extra: Record<string, unknown>) => {
    try {
      await supabaseAdmin.from('api_gateway_logs').insert({
        route: `/gateway/${action}`,
        method: 'POST',
        status_code: status,
        duration_ms: Date.now() - startTime,
        client_ip: clientIP,
        consumer_type: `api:${consumer.name}`,
        consumer_id: consumer.id,
        request_id: row.id,
        user_agent: req.headers.get('user-agent') || null,
        response_size: null,
      });
      await supabaseAdmin.from('audit_logs').insert({
        action: `GATEWAY_${action.toUpperCase()}`,
        table_name: 'maintenance_requests',
        record_id: row.id,
        new_values: { consumer_id: consumer.id, consumer_name: consumer.name, ip: clientIP, ...extra },
      });
    } catch (_) { /* ignore */ }
  };

  // ── get_status ────────────────────────────────────────────────
  if (action === 'get_status') {
    await logAction(200, {});
    return new Response(
      JSON.stringify({
        success: true,
        request_id: row.id,
        request_number: row.request_number,
        status: row.status,
        workflow_stage: row.workflow_stage,
        workflow_stage_v2: row.workflow_stage_v2,
        track_url: `https://uberfix.alazab.com/track/${row.id}`,
        created_at: row.created_at,
        updated_at: row.updated_at,
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  // ── transition_stage ──────────────────────────────────────────
  if (action === 'transition_stage') {
    if (!body.to_stage) {
      return errorResponse('to_stage is required', 'مطلوب to_stage', 400);
    }

    // إغلاق الطلب يستلزم تقييمًا من 1 إلى 5 — نسمح بتمريره مع نفس الطلب.
    if (body.to_stage === 'closed') {
      const rating = Number(body.rating);
      if (Number.isInteger(rating) && rating >= 1 && rating <= 5) {
        const patch: Record<string, unknown> = { rating };
        if (typeof body.feedback === 'string' && body.feedback.trim()) {
          patch.feedback_comment = body.feedback.trim();
        }
        const { error: ratingErr } = await supabaseAdmin
          .from('maintenance_requests')
          .update(patch)
          .eq('id', row.id);
        if (ratingErr) {
          await logAction(400, { error: ratingErr.message, stage: 'rating_update' });
          return errorResponse(ratingErr.message, `تعذر حفظ التقييم: ${ratingErr.message}`, 400);
        }
      } else if (body.rating !== undefined) {
        return errorResponse('rating must be an integer between 1 and 5', 'التقييم يجب أن يكون رقمًا من 1 إلى 5', 400);
      }
    }

    const { data: rpcData, error: rpcErr } = await supabaseAdmin.rpc('fn_transition_request_stage', {
      p_request_id: row.id,
      p_to_stage: body.to_stage,
      p_actor: actorId,
      p_reason: body.reason || `api:${consumer.name}`,
      p_metadata: {
        source: 'api',
        consumer_id: consumer.id,
        consumer_name: consumer.name,
        delegated_actor_id: actorId,
        ip: clientIP,
      },
    });
    if (rpcErr) {
      await logAction(400, { error: rpcErr.message, to_stage: body.to_stage });
      return errorResponse(rpcErr.message, `تعذر نقل المرحلة: ${rpcErr.message}`, 400, {
        from_stage: row.workflow_stage_v2,
        to_stage: body.to_stage,
      });
    }
    await logAction(200, { from_stage: row.workflow_stage_v2, to_stage: rpcData });
    return new Response(
      JSON.stringify({
        success: true,
        request_id: row.id,
        request_number: row.request_number,
        from_stage: row.workflow_stage_v2,
        to_stage: rpcData,
        track_url: `https://uberfix.alazab.com/track/${row.id}`,
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  // ── cancel ────────────────────────────────────────────────────
  if (action === 'cancel') {
    const { data: rpcData, error: rpcErr } = await supabaseAdmin.rpc('fn_transition_request_stage', {
      p_request_id: row.id,
      p_to_stage: 'cancelled',
      p_actor: actorId,
      p_reason: body.reason || 'cancelled_via_api',
      p_metadata: {
        source: 'api',
        consumer_id: consumer.id,
        consumer_name: consumer.name,
        delegated_actor_id: actorId,
        action: 'cancel',
        ip: clientIP,
      },
    });
    if (rpcErr) {
      await logAction(400, { error: rpcErr.message });
      return errorResponse(rpcErr.message, `تعذر إلغاء الطلب: ${rpcErr.message}`, 400);
    }
    await logAction(200, { from_stage: row.workflow_stage_v2, to_stage: rpcData });
    return new Response(
      JSON.stringify({
        success: true,
        request_id: row.id,
        request_number: row.request_number,
        cancelled: true,
        from_stage: row.workflow_stage_v2,
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  // ── add_note ──────────────────────────────────────────────────
  if (action === 'add_note') {
    const note = sanitize(body.note, 1000);
    if (!note) return errorResponse('note is required', 'الملاحظة مطلوبة', 400);
    try {
      await supabaseAdmin.from('request_lifecycle').insert({
        request_id: row.id,
        status: row.workflow_stage || 'submitted',
        update_type: 'note',
        update_notes: note,
        metadata: { source: 'api', consumer_id: consumer.id, consumer_name: consumer.name },
      });
    } catch (e: any) {
      return errorResponse(e.message || 'Failed to add note', 'فشل إضافة الملاحظة', 500);
    }
    await logAction(200, { note_length: note.length });
    return new Response(
      JSON.stringify({ success: true, request_id: row.id, note_added: true }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  return errorResponse(`Unknown action: ${action}`, `إجراء غير معروف: ${action}`, 400);
}

// ─── Main Handler ────────────────────────────────────────────────────

export async function handleMaintenance(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return errorResponse('Method not allowed', 'الطريقة غير مسموحة', 405);
  }

  const startTime = Date.now();
  const clientIP = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 
                   req.headers.get('cf-connecting-ip') || 'unknown';
  const idempotencyKey = req.headers.get('idempotency-key') || req.headers.get('x-idempotency-key');
  const rawBodyText = await req.clone().text();

  try {
    const body: GatewayRequest = JSON.parse(rawBodyText || '{}');

    // ─── Validate Channel ────────────────────────────────────────
    if (!body.channel || !VALID_CHANNELS.includes(body.channel)) {
      return errorResponse('Invalid channel', 'قناة غير صالحة', 400, { valid_channels: VALID_CHANNELS });
    }

    if (body.images !== undefined && (!Array.isArray(body.images) || body.images.length > 5 || body.images.some((image) => typeof image !== 'string' || image.length > 7_000_000))) {
      return errorResponse('Invalid images', 'يُسمح بخمس صور كحد أقصى، وبحجم لا يتجاوز 5 ميجابايت للصورة', 400);
    }

    // ─── Supabase Admin Client ───────────────────────────────────
    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    );

    // ─── Auth: OAuth2 Bearer (preferred) → API Key (fallback) ────
    let consumer: ApiConsumer | null = null;
    let oauthPayload: GatewayTokenPayload | null = null;

    if (OAUTH_CHANNELS.includes(body.channel) || API_KEY_CHANNELS.includes(body.channel)) {
      const oauthRes = await authenticateOAuthBearer(req, supabaseAdmin);
      if (oauthRes.error) return oauthRes.error;
      consumer = oauthRes.consumer;
      oauthPayload = oauthRes.payload;

      if (!consumer && API_KEY_CHANNELS.includes(body.channel)) {
        const keyRes = await authenticateApiKey(req, supabaseAdmin);
        if (keyRes.error) return keyRes.error;
        consumer = keyRes.consumer;
      }

      if (consumer) {
        // ملاحظة: التحقق من الصلاحيات يحدث بعد تحديد الإجراء (action) أدناه،
        // لأن كل إجراء له صلاحية مختلفة (read / write / transition / cancel).



        // Distributed (Redis) rate limiting per consumer
        const consumerLimit = consumer.rate_limit_per_minute || 30;
        const count = await cacheIncr(`gw:rl:consumer:${consumer.id}`, 60);
        if (count > consumerLimit) return createRateLimitResponse();
      } else {
        // No credentials presented for an API channel
        if (API_KEY_CHANNELS.includes(body.channel)) {
          return errorResponse(
            'Authentication required',
            'مطلوب توثيق: أرسل x-api-key أو Bearer JWT',
            401
          );
        }
      }
    }

    if (!consumer) {
      // Default IP-based rate limiting for internal/non-authenticated channels
      const isAllowed = rateLimit(`gateway_${clientIP}`, { windowMs: 60_000, maxRequests: 10 });
      if (!isAllowed) return createRateLimitResponse();
    }

    // ─── Action Routing ──────────────────────────────────────────
    // Default action = 'create_request' for backward compatibility
    const action = body.action || 'create_request';

    // ─── Scope enforcement per action (OAuth + API key) ──────────
    if (consumer) {
      const requiredScope = requiredScopeFor(action);
      const consumerScopes = consumer.scopes ?? [];
      const scopeDenied = oauthPayload
        ? !hasScope(oauthPayload, [requiredScope, '*'])
        : action === 'create_request'
          ? !consumerScopes.some((s) => s === '*' || s === requiredScope)
          : false; // باقي الإجراءات يتحقق منها handleConsumerAction

      if (scopeDenied) {
        return errorResponse(
          'Insufficient scope',
          `الصلاحيات غير كافية. مطلوب ${requiredScope}`,
          403,
          { required_scope: requiredScope },
        );
      }
    }

    if (action !== 'create_request') {
      // All non-create actions require an authenticated consumer (API key or OAuth).
      if (!consumer) {
        return errorResponse(
          'Authentication required for this action',
          'مطلوب توثيق x-api-key لهذا الإجراء',
          401
        );
      }
      return await handleConsumerAction(supabaseAdmin, consumer, action, body, clientIP, req, startTime);
    }

    // ─── Idempotency (only for authenticated consumers) ──────────
    let requestHash = '';
    if (consumer && idempotencyKey) {
      requestHash = await hashRequest('POST', '/maintenance-gateway', rawBodyText);
      const hit = await checkIdempotency({
        consumerId: consumer.id,
        idempotencyKey,
        requestHash,
      });
      if (hit) {
        return new Response(JSON.stringify(hit.body), {
          status: hit.status,
          headers: {
            ...corsHeaders,
            'Content-Type': 'application/json',
            'Idempotent-Replay': 'true',
          },
        });
      }

      // نتيجة القفل ملزمة: لو مستهلك آخر يملك نفس المفتاح لا ننشئ طلبًا مكررًا.
      const gotLock = await reserveIdempotency({
        consumerId: consumer.id,
        idempotencyKey,
        requestHash,
      });

      if (!gotLock) {
        const replay = await checkIdempotency({
          consumerId: consumer.id,
          idempotencyKey,
          requestHash,
        });
        if (replay && replay.status !== 425) {
          return new Response(JSON.stringify(replay.body), {
            status: replay.status,
            headers: {
              ...corsHeaders,
              'Content-Type': 'application/json',
              'Idempotent-Replay': 'true',
            },
          });
        }
        return new Response(
          JSON.stringify({
            error: 'Request still being processed',
            message_ar: 'نفس مفتاح التكرار قيد المعالجة الآن، أعد المحاولة بعد ثانيتين',
            retry_after: 2,
          }),
          {
            status: 425,
            headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Retry-After': '2' },
          },
        );
      }
    }

    // ─── Validate Client Name ────────────────────────────────────
    const clientName = sanitize(body.client_name, 100);
    if (!clientName) {
      return errorResponse('client_name is required', 'اسم العميل مطلوب', 400);
    }

    // ─── Normalize & Sanitize ────────────────────────────────────
    const clientPhone = sanitizePhone(body.client_phone);
    if (!clientPhone || clientPhone.length < 8) {
      return errorResponse('client_phone is required (min 8 digits)', 'رقم الهاتف مطلوب (8 أرقام على الأقل)', 400);
    }
    const clientEmail = body.client_email?.trim().toLowerCase().slice(0, 100) || '';
    const serviceType = normalizeServiceType(body.service_type);
    const priority = normalizePriority(body.priority);
    const description = sanitize(body.description, 500);
    const location = sanitize(body.location, 200);
    const serviceLabel = SERVICE_LABELS[serviceType] || serviceType;

    // ─── Routing fields only from proven callers ─────────────────
    // القنوات العامة تُستدعى من المتصفح أيضًا؛ الزائر لا يختار شركة أو فرعًا أو عقارًا أو فنيًا.
    const droppedRouting = stripUntrustedRouting(
      body as unknown as Record<string, unknown>,
      canChooseRouting({
        hasConsumer: !!consumer,
        channel: body.channel,
        trustedServer: isTrustedServerCaller(
          req.headers.get('authorization'),
          Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
        ),
      }),
    );
    if (droppedRouting.length) {
      console.warn(`Gateway [${body.channel}] ignored routing fields from an unproven caller: ${droppedRouting.join(',')}`);
    }

    // ─── Resolve Company & Branch ────────────────────────────────
    const orgResult = await resolveCompanyBranch(supabaseAdmin, body, consumer);
    if (orgResult.error) return orgResult.error;

    if (body.preventive_run_id) {
      const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') || '';
      const { data: authData, error: authError } = await supabaseAdmin.auth.getUser(token);
      if (authError || !authData.user || body.channel !== 'internal') return errorResponse('Forbidden', 'جلسة مستخدم مطلوبة', 403);
      const caller = createClient(Deno.env.get('SUPABASE_URL') || '', Deno.env.get('SUPABASE_ANON_KEY') || '', { global: { headers: { Authorization: `Bearer ${token}` } } });
      const { data: run } = await caller.from('preventive_plan_runs').select('id,plan_id,request_id,due_date,claimed_by').eq('id', body.preventive_run_id).maybeSingle();
      if (!run) return errorResponse('Forbidden', 'استحقاق غير متاح', 403);
      const { data: plan } = await caller.from('preventive_plans').select('*').eq('id', run.plan_id).maybeSingle();
      if (!plan || !plan.is_active || plan.company_id !== orgResult.companyId || plan.property_id !== body.property_id) return errorResponse('Forbidden', 'الخطة لا تتبع الشركة أو العقار', 403);
      if (run.request_id) {
        const { data: old } = await caller.from('maintenance_requests').select('id,request_number,created_at').eq('id', run.request_id).maybeSingle();
        if (old) return new Response(JSON.stringify({ success: true, request_id: old.id, request_number: old.request_number, created_at: old.created_at, replayed: true }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }
      body.client_name = plan.client_name; body.client_phone = plan.client_phone;
    }

    // ─── Create Maintenance Request ──────────────────────────────
    const requestData: Record<string, unknown> = {
      company_id: orgResult.companyId,
      branch_id: orgResult.branchId,
      title: `طلب صيانة - ${serviceLabel}`,
      description: description || `طلب صيانة ${serviceLabel}`,
      service_type: serviceType,
      status: 'Open',
      workflow_stage: 'submitted',
      workflow_stage_v2: 'submitted',
      channel: consumer ? `api:${consumer.name}` : body.channel,
      priority,
      client_name: clientName,
      client_phone: clientPhone || null,
      client_email: clientEmail || null,
      location: location || body.branch_name || null,
    };

    if (body.property_id) requestData.property_id = body.property_id;
    if (body.preventive_run_id) requestData.preventive_run_id = body.preventive_run_id;

    // ─── Geo coordinates (from map-driven intake) ────────────────
    const latNum = typeof body.latitude === 'number' ? body.latitude : Number(body.latitude);
    const lngNum = typeof body.longitude === 'number' ? body.longitude : Number(body.longitude);
    if (Number.isFinite(latNum) && Number.isFinite(lngNum) && latNum >= -90 && latNum <= 90 && lngNum >= -180 && lngNum <= 180) {
      requestData.latitude = latNum;
      requestData.longitude = lngNum;
    }

    // ─── Pre-assigned technician (selected on the map) ───────────
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (body.assigned_technician_id && uuidRe.test(body.assigned_technician_id)) {
      requestData.assigned_technician_id = body.assigned_technician_id;
    }

    // Track which API consumer created this request for scope-limited operations later.
    if (consumer) requestData.created_via_consumer_id = consumer.id;

    // ─── Auto-register customer from phone (before insert so we can attribute) ─
    let autoUserId: string | null = null;
    if (clientPhone) {
      autoUserId = await ensureCustomerAccount(
        supabaseAdmin,
        clientPhone,
        // If the caller passed a real name (not the "زائر" fallback), use it
        clientName && clientName !== 'زائر' ? clientName : null,
        clientEmail || null,
      );
      if (autoUserId) {
        requestData.created_by = autoUserId;
      }
    }

    const { data: created, error: createError } = await supabaseAdmin
      .from('maintenance_requests')
      .insert([requestData])
      .select('id, request_number, created_at')
      .single();

    if (createError?.code === '23505' && body.preventive_run_id) {
      const { data: replay } = await supabaseAdmin.from('maintenance_requests').select('id,request_number,created_at').eq('preventive_run_id', body.preventive_run_id).maybeSingle();
      if (replay) return new Response(JSON.stringify({ success: true, request_id: replay.id, request_number: replay.request_number, created_at: replay.created_at, replayed: true }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }
    if (createError) {
      console.error(`❌ Gateway [${body.channel}] insert failed:`, createError);
      return errorResponse('Failed to create request', 'فشل في إنشاء الطلب', 500);
    }

    // ─── Upload Images ───────────────────────────────────────────
    let uploadedImages = 0;
    if (body.images?.length) {
      uploadedImages = await uploadImages(supabaseAdmin, created.id, body.images);
    }

    // ─── Audit Log ───────────────────────────────────────────────
    const durationMs = Date.now() - startTime;
    await supabaseAdmin.from('audit_logs').insert({
      action: 'GATEWAY_REQUEST_CREATED',
      table_name: 'maintenance_requests',
      record_id: created.id,
      new_values: {
        channel: body.channel,
        consumer_name: consumer?.name || null,
        request_number: created.request_number,
        service_type: serviceType,
        priority,
        source_id: body.source_id || null,
        source_metadata: body.source_metadata || null,
        ip: clientIP,
        duration_ms: durationMs,
        images_count: uploadedImages,
      }
    });

    // ─── API Gateway Logs ────────────────────────────────────────
    try {
      await supabaseAdmin.from('api_gateway_logs').insert({
        route: `/gateway/${body.channel}`,
        method: 'POST',
        status_code: 201,
        duration_ms: durationMs,
        client_ip: clientIP,
        consumer_type: consumer ? `api:${consumer.name}` : body.channel,
        consumer_id: consumer?.id || body.source_id || null,
        request_id: created.id,
        user_agent: req.headers.get('user-agent') || null,
        response_size: null,
      });
    } catch (logErr) {
      console.warn('Gateway log insert failed:', logErr);
    }

    // ─── Notifications ───────────────────────────────────────────
    sendNotifications(supabaseAdmin, created.id, created.request_number, clientPhone, serviceLabel, body.channel);

    console.log(`✅ Gateway [${body.channel}${consumer ? `:${consumer.name}` : ''}] → ${created.request_number} (${durationMs}ms)`);

    const response: GatewayResponse = {
      success: true,
      request_id: created.id,
      request_number: created.request_number,
      track_url: `https://uberfix.alazab.com/track/${created.id}`,
      channel: body.channel,
      created_at: created.created_at,
    };

    // Persist idempotent response so retries replay it
    if (consumer && idempotencyKey) {
      try {
        await storeIdempotentResponse({
          consumerId: consumer.id,
          idempotencyKey,
          requestHash,
          status: 201,
          body: response,
        });
      } catch (e) {
        console.warn('storeIdempotentResponse failed:', e);
      }
    }

    // Fan-out webhook event (best-effort, fire-and-forget)
    try {
      supabaseAdmin.functions.invoke('api-webhook-dispatcher', {
        body: {
          event_type: 'maintenance_request.created',
          event_id: created.id,
          consumer_id: consumer?.id ?? null,
          payload: {
            request_id: created.id,
            request_number: created.request_number,
            channel: body.channel,
            service_type: serviceType,
            priority,
            client_name: clientName,
            created_at: created.created_at,
          },
        },
      }).catch(() => null);
    } catch (_) { /* ignore */ }

    return new Response(JSON.stringify(response), {
      status: 201,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });

  } catch (error) {
    const durationMs = Date.now() - startTime;
    console.error(`❌ Gateway error (${durationMs}ms):`, error);

    try {
      const supabaseAdmin = createClient(
        Deno.env.get('SUPABASE_URL') ?? '',
        Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
      );
      await supabaseAdmin.from('api_gateway_logs').insert({
        route: '/gateway/error',
        method: 'POST',
        status_code: 500,
        duration_ms: durationMs,
        client_ip: clientIP,
        consumer_type: 'unknown',
        request_id: crypto.randomUUID(),
        user_agent: req.headers.get('user-agent') || null,
      });
    } catch (_) { /* ignore */ }

    return errorResponse('Internal server error', 'حدث خطأ داخلي', 500);
  }
}
