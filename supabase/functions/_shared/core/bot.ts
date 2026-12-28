import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { corsHeaders } from '../cors.ts';
import { findApiConsumer, touchApiConsumer } from '../api-consumer.ts';
import { handleMaintenance } from './maintenance.ts';
import { normalizePhone, phoneSearchVariants, phonesMatch } from '../phone.ts';
import { assignDenial, branchScope, cancelDenial } from './bot-access.ts';


const SERVICE_TYPE_LABELS: Record<string, string> = {
  plumbing: "سباكة", electrical: "كهرباء", ac: "تكييف", painting: "دهانات",
  carpentry: "نجارة", cleaning: "تنظيف", general: "صيانة عامة",
  appliance: "أجهزة منزلية", pest_control: "مكافحة حشرات", landscaping: "حدائق وتنسيق",
  finishing: "تشطيبات", renovation: "ترميم",
};

// ملاحظة: أي انتقال مرحلة يمر عبر fn_transition_request_stage ولا يُكتب مباشرة على العمود.
// قانونية الانتقال تُحكم بجدول workflow_transitions ودور الـactor، ولا تُكرَّر هنا.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// الحالات النهائية - لا يجوز التعديل عليها
const TERMINAL_STAGES = new Set(['closed', 'paid', 'cancelled']);

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
  });
}

/** سياق المتصل: هل هو موظف / مستهلك API موثق / عام (anon) */
interface CallerCtx {
  isStaff: boolean;
  isGlobalStaff: boolean;
  isApiConsumer: boolean;
  userId: string | null;
  verifiedPhone: string | null;
  companyId: string | null;
  branchId: string | null;
  /** الفاعل الحقيقي المستخدم في fn_transition_request_stage (مستخدم مفوَّض أو مستخدم مصادق) */
  actorId: string | null;
  /** صلاحيات مفتاح API المحفوظة له */
  scopes: string[];
}

/** يتحقق من ملكية الطلب عبر رقم الهاتف — إلزامي للمتصلين العموميين */
function verifyOwnership(
  caller: CallerCtx,
  clientPhone: unknown,
  recordPhone: unknown,
): { ok: true } | { ok: false; error: string } {
  if (caller.isStaff || caller.isApiConsumer) return { ok: true };

  const sent = typeof clientPhone === 'string' ? clientPhone.replace(/\D/g, '') : '';
  if (sent.length < 9) {
    return { ok: false, error: 'client_phone مطلوب للتحقق من ملكية الطلب' };
  }
  const stored = typeof recordPhone === 'string' ? recordPhone.replace(/\D/g, '') : '';
  if (stored.length < 9 || stored.slice(-9) !== sent.slice(-9)) {
    return { ok: false, error: 'غير مصرح بالوصول إلى هذا الطلب' };
  }
  return { ok: true };
}

function verifyCompanyScope(caller: CallerCtx, record: { company_id?: string | null; branch_id?: string | null }) {
  if (caller.isGlobalStaff) return true;
  if (!caller.isStaff && !caller.isApiConsumer) return true;
  return !!caller.companyId && record.company_id === caller.companyId && (!caller.branchId || record.branch_id === caller.branchId);
}

export async function handleBot(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const supabase = createClient(supabaseUrl, supabaseServiceKey);

  try {
    if (req.method !== 'POST') {
      return jsonResponse({ success: false, error: 'Method not allowed' }, 405);
    }

    // Support both API key auth and Supabase JWT auth
    const apiKey = req.headers.get('x-api-key');
    let authenticated = false;
    let consumerId: string | null = null;
    const caller: CallerCtx = { isStaff: false, isGlobalStaff: false, isApiConsumer: false, userId: null, verifiedPhone: null, companyId: null, branchId: null, actorId: null, scopes: [] };

    if (apiKey) {
      // External API consumer auth (المفاتيح مخزّنة كبصمة SHA-256)
      const consumer = await findApiConsumer(supabase, apiKey);
      if (consumer) {
        authenticated = true;
        consumerId = consumer.id;
        caller.isApiConsumer = true;
        caller.companyId = consumer.company_id;
        caller.branchId = consumer.branch_id;
        caller.scopes = consumer.scopes ?? [];
        // هوية تشغيلية مفوَّضة للمفتاح (لا نستخدم معرّف المستهلك نفسه كـactor)
        const delegated = (consumer.metadata as Record<string, unknown> | null)?.delegated_actor_id;
        if (typeof delegated === 'string' && UUID_RE.test(delegated)) {
          caller.actorId = delegated;
        }
        touchApiConsumer(supabase, consumer);
      } else {
        return jsonResponse(
          { success: false, error: 'Invalid or inactive API key', message_ar: 'مفتاح API غير صالح أو معطل' },
          403,
        );
      }
    }


    // Also check Supabase JWT (for internal app usage)
    const authHeader = req.headers.get('Authorization');
    if (authHeader?.startsWith('Bearer ')) {
      const token = authHeader.replace('Bearer ', '');
      const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
      // Allow anon key (public bot widget) or valid user JWT
      if (token === anonKey) {
        authenticated = true;
      } else {
        const anonClient = createClient(supabaseUrl, anonKey, {
          global: { headers: { Authorization: authHeader } }
        });
        const { data: { user } } = await anonClient.auth.getUser();
        if (user) {
          authenticated = true;
          caller.userId = user.id;
          caller.verifiedPhone = user.phone_confirmed_at ? normalizePhone(user.phone) : null;
          caller.actorId = user.id;
          const { data: staffRoles } = await supabase
            .from('user_roles')
            .select('role')
            .eq('user_id', user.id)
            .in('role', ['admin', 'manager', 'owner', 'staff', 'dispatcher', 'engineering']);
          caller.isStaff = Array.isArray(staffRoles) && staffRoles.length > 0;
          caller.isGlobalStaff = !!staffRoles?.some((r: any) => ['admin', 'owner'].includes(r.role));
          if (caller.isStaff && !caller.isGlobalStaff) {
            const { data: profile } = await supabase.from('profiles').select('company_id').eq('id', user.id).maybeSingle();
            caller.companyId = profile?.company_id ?? null;
          }
        }
      }
    }

    if (!authenticated) {
      return new Response(JSON.stringify({ success: false, error: 'Unauthorized' }), {
        status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const parsedBody = await req.json().catch(() => ({}));
    const { action, session_id, metadata } = parsedBody ?? {};
    const payload = (parsedBody?.payload ?? {}) as Record<string, unknown>;

    if (!action) {
      return jsonResponse(
        { success: false, error: 'action is required', message_ar: 'الحقل action مطلوب' },
        400,
      );
    }


    // Log the gateway request
    await supabase.from('api_gateway_logs').insert({
      route: `bot-gateway/${action}`,
      method: 'POST',
      status_code: 200,
      duration_ms: 0,
      request_id: crypto.randomUUID(),
      client_ip: '0.0.0.0',
      consumer_id: consumerId,
      consumer_type: consumerId ? 'api_consumer' : 'app',
      user_agent: req.headers.get('user-agent'),
      request_body: JSON.stringify({ action, payload: { ...payload, client_phone: payload.client_phone ? '***' : undefined } }),
    }).then(({ error }) => { if (error) console.error('Log insert error:', error); });

    let result: any;

    switch (action) {
      case 'create_request':
        result = await handleCreateRequest(supabase, supabaseUrl, payload, metadata);
        break;
      case 'check_status':
        result = await handleCheckStatus(supabase, payload, caller);
        break;
      case 'get_request_details':
        result = await handleGetRequestDetails(supabase, payload, caller);
        break;
      case 'update_request':
        result = await handleUpdateRequest(supabase, payload, consumerId, caller);
        break;
      case 'cancel_request':
        result = await handleCancelRequest(supabase, payload, consumerId, caller);
        break;
      case 'add_note':
        result = await handleAddNote(supabase, payload, consumerId, caller);
        break;
      case 'assign_technician':
        result = await handleAssignTechnician(supabase, supabaseUrl, supabaseServiceKey, payload, caller);
        break;
      case 'list_technicians':
        result = await handleListTechnicians(supabase, payload);
        break;
      case 'list_categories':
        result = await handleListCategories(supabase);
        break;
      case 'list_services':
        result = handleListServices();
        break;
      case 'get_branches':
        result = await handleGetBranches(supabase, caller);
        break;
      case 'find_nearest_branch':
        result = await handleFindNearestBranch(supabase, payload, caller);
        break;
      case 'collect_customer_info':
        result = await handleCollectCustomerInfo(supabase, payload, session_id, caller);
        break;
      case 'get_quote':
        result = await handleGetQuote(supabase, payload, metadata);
        break;
      default:
        result = { success: false, error: `Unknown action: ${action}` };
    }

    return jsonResponse(result, result.success ? 200 : 400);

  } catch (error) {
    console.error('Bot Gateway error:', error);
    return jsonResponse({ success: false, error: 'Internal server error' }, 500);
  }
}

async function handleCreateRequest(supabase: any, supabaseUrl: string, payload: any, metadata?: any) {
  const { client_name, client_phone, client_email, location, service_type, title, description, priority, latitude, longitude } = payload;

  if (!client_name || !client_phone || !location || !title || !description) {
    return { success: false, error: 'Missing required fields: client_name, client_phone, location, title, description' };
  }

  // Route through unified maintenance engine for unified tracking.
  // الاستدعاء داخلي (in-process): لا نمرر Service Role كـ Bearer لأن محرك الصيانة
  // سيحاول تفسيره كتوكن OAuth للبوابة. قناة bot_gateway قناة داخلية موثوقة.
  try {
    const mreq = new Request(`${supabaseUrl}/functions/v1/gateway`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        channel: 'bot_gateway',
        client_name,
        client_phone,
        client_email: client_email || null,
        location,
        service_type: service_type || 'general',
        title,
        description,
        priority: priority || 'medium',
        latitude: latitude || null,
        longitude: longitude || null,
        source_metadata: {
          bot_source: metadata?.source || 'azabot',
          ...(metadata || {}),
        },
      }),
    });

    const gatewayResp = await handleMaintenance(mreq);
    const gatewayResult = await gatewayResp.json();

    if (gatewayResp.ok && gatewayResult.request_id) {
      // ملاحظة: محرك الصيانة يرسل إشعار واتساب الموحد بنفسه،
      // فلا نرسل رسالة ثانية من هنا لتجنب التكرار.
      return {
        success: true,
        request_id: gatewayResult.request_id,
        tracking_number: gatewayResult.request_number,
        message: `تم إنشاء الطلب بنجاح. رقم التتبع: ${gatewayResult.request_number || gatewayResult.request_id}`,
      };
    }

    return { success: false, error: gatewayResult.error || 'Failed to create request via gateway' };
  } catch (err) {
    console.error('Gateway call error:', err);
    return { success: false, error: 'فشل في إنشاء الطلب' };
  }
}

async function handleCheckStatus(supabase: any, payload: any, caller: CallerCtx) {
  const { search_term, search_type } = payload;
  const term = typeof search_term === 'string' ? search_term.trim().slice(0, 100) : '';
  if (!term) return { success: false, error: 'search_term is required' };
  const isPublicCaller = !caller.isStaff && !caller.isApiConsumer;
  if (isPublicCaller && !caller.verifiedPhone) {
    return { success: false, error: 'تحقق من رقم واتساب قبل استعراض طلبات الصيانة' };
  }
  if ((caller.isApiConsumer || (caller.isStaff && !caller.isGlobalStaff)) && !caller.companyId) {
    return { success: false, error: 'لا يوجد نطاق شركة لهذا الحساب' };
  }
  const makeQuery = () => {
    let q = supabase.from('maintenance_requests')
      .select('id, title, status, priority, service_type, created_at, client_name, client_phone, request_number')
      .order('created_at', { ascending: false }).limit(5);
    if (caller.isApiConsumer || (caller.isStaff && !caller.isGlobalStaff)) {
      q = q.eq('company_id', caller.companyId);
      if (caller.branchId) q = q.eq('branch_id', caller.branchId);
    } else if (isPublicCaller) {
      q = q.in('client_phone', phoneSearchVariants(caller.verifiedPhone));
    }
    return q;
  };
  let first = makeQuery();
  let second = makeQuery();
  if (search_type === 'phone') {
    if (!caller.isStaff && !caller.isApiConsumer) return { success: false, error: 'غير مسموح بالبحث برقم الهاتف' };
    const digits = term.replace(/\D/g, '').slice(-9);
    if (digits.length < 9) return { success: false, error: 'رقم الهاتف غير صالح' };
    first = first.ilike('client_phone', `%${digits.replace(/[\\%_]/g, '\\$&')}`);
    second = second.ilike('client_phone', `%${digits.replace(/[\\%_]/g, '\\$&')}`);
  } else {
    if (isPublicCaller) {
      const variants = phoneSearchVariants(caller.verifiedPhone);
      first = first.in('client_phone', variants);
      second = second.in('client_phone', variants);
    }
    if (search_type === 'request_number' || term.startsWith('UF')) {
      const safeTerm = term.replace(/[\\%_]/g, '\\$&');
      first = first.ilike('request_number', `%${safeTerm}%`);
      second = second.ilike('request_number', `%${safeTerm}%`);
    } else {
      const safeTerm = term.replace(/[\\%_]/g, '\\$&');
      first = first.ilike('title', `%${safeTerm}%`);
      second = second.ilike('request_number', `%${safeTerm}%`);
    }
  }
  const [a, b] = await Promise.all([first, second]);
  if (a.error || b.error) return { success: false, error: 'تعذر البحث عن الطلب' };
  const data = [...(a.data || []), ...(b.data || [])]
    .filter((row, index, all) => all.findIndex((candidate) => candidate.id === row.id) === index)
    .sort((x, y) => Date.parse(y.created_at) - Date.parse(x.created_at)).slice(0, 5);

  return {
    success: true,
    data: (data || []).map((r: any) => ({
      request_number: r.request_number,
      title: r.title,
      status: r.status,
      priority: r.priority,
      service: SERVICE_TYPE_LABELS[r.service_type] || r.service_type,
      date: r.created_at,
    })),
  };
}

function handleListServices() {
  return {
    success: true,
    data: Object.entries(SERVICE_TYPE_LABELS).map(([key, label]) => ({ key, label })),
  };
}

async function handleGetBranches(supabase: any, caller: CallerCtx) {
  // الفروع تخص شركات العملاء: تُعرض لمن له شركة فقط، ولفروع شركته.
  const scope = branchScope(caller);
  if ('denied' in scope) return { success: false, error: scope.denied };
  let query = supabase
    .from('branches')
    .select('id, name, address, city, opening_hours')
    .order('name');
  if (scope.companyId) query = query.eq('company_id', scope.companyId);
  if (scope.branchId) query = query.eq('id', scope.branchId);
  const { data, error } = await query;

  if (error) return { success: false, error: error.message };
  return { success: true, data: data || [] };
}

async function handleGetQuote(supabase: any, payload: any, metadata?: any) {
  const { service_type, description, location, area_sqm, client_name, client_phone } = payload;

  if (!service_type || !description || !client_name || !client_phone) {
    return { success: false, error: 'Missing required fields: service_type, description, client_name, client_phone' };
  }

  // Store quote request as a maintenance request with special status
  const { data: company } = await supabase
    .from('companies').select('id').order('created_at').limit(1).maybeSingle();
  const { data: branch } = await supabase
    .from('branches').select('id').eq('company_id', company?.id ?? '').order('created_at').limit(1).maybeSingle();
  if (!company?.id || !branch?.id) {
    return { success: false, error: 'لا توجد شركة/فرع افتراضي لتسجيل عرض السعر' };
  }

  const { data: request, error } = await supabase
    .from('maintenance_requests')
    .insert({
      company_id: company.id,
      branch_id: branch.id,
      title: `طلب عرض سعر - ${SERVICE_TYPE_LABELS[service_type] || service_type}`,
      description: `${description}${area_sqm ? `\nالمساحة: ${area_sqm} م²` : ''}\nالموقع: ${location || 'غير محدد'}`,
      client_name,
      client_phone,
      location: location || null,
      service_type,
      priority: 'medium',
      status: 'pending',
      channel: 'bot_gateway',
      customer_notes: `طلب عرض سعر عبر عزبوت - ${metadata?.source || 'web'}`,
    })
    .select('id, request_number')
    .single();

  if (error) return { success: false, error: error.message };

  return {
    success: true,
    request_id: request.id,
    tracking_number: request.request_number,
    message: 'تم استلام طلب عرض السعر. سيتم التواصل معك خلال 24 ساعة.',
  };
}

// ============================================================
// NEW HANDLERS — Full lifecycle for AzaBot
// ============================================================

/** تفاصيل طلب واحد كاملة (للبوت لعرضها للعميل) */
async function handleGetRequestDetails(supabase: any, payload: any, caller: CallerCtx) {
  const { request_id, request_number, client_phone } = payload;
  if (!request_id && !request_number) {
    return { success: false, error: 'request_id أو request_number مطلوب' };
  }
  const isPublicCaller = !caller.isStaff && !caller.isApiConsumer;
  if (isPublicCaller && !caller.verifiedPhone) {
    return { success: false, error: 'تحقق من رقم واتساب قبل استعراض تفاصيل الطلب' };
  }

  let query = supabase
    .from('maintenance_requests')
    .select('id, request_number, title, description, status, workflow_stage, priority, service_type, location, client_name, client_phone, estimated_cost, actual_cost, assigned_technician_id, assigned_vendor_id, created_at, updated_at, sla_complete_due, branch_id')
    .limit(1);

  // التحقق الإلزامي: المتصل العام يجب أن يقدّم رقم هاتف قبل أي استعلام
  if (isPublicCaller) {
    query = query.in('client_phone', phoneSearchVariants(caller.verifiedPhone));
  }

  if ((caller.isApiConsumer || (caller.isStaff && !caller.isGlobalStaff)) && !caller.companyId) {
    return { success: false, error: 'لا يوجد نطاق شركة لهذا الحساب' };
  }
  if (caller.isApiConsumer || (caller.isStaff && !caller.isGlobalStaff)) {
    query = query.eq('company_id', caller.companyId);
    if (caller.branchId) query = query.eq('branch_id', caller.branchId);
  }

  if (request_id) query = query.eq('id', request_id);
  else query = query.eq('request_number', request_number);

  const { data, error } = await query.maybeSingle();
  if (error) return { success: false, error: error.message };
  if (!data) return { success: false, error: 'الطلب غير موجود' };

  // التحقق الإلزامي من الملكية (يُتخطى فقط للموظفين ومستهلكي API الموثقين)
  const own = isPublicCaller
    ? (phonesMatch(caller.verifiedPhone, data.client_phone)
      ? { ok: true as const }
      : { ok: false as const, error: 'غير مصرح بالوصول إلى هذا الطلب' })
    : verifyOwnership(caller, client_phone, data.client_phone);
  if (!own.ok) return { success: false, error: own.error };

  // جلب بيانات الفني لو موجود
  let technician = null;
  if (data.assigned_technician_id) {
    const { data: tech } = await supabase
      .from('technicians')
      .select(caller.isStaff || caller.isApiConsumer
        ? 'id, name, specialization, rating, phone'
        : 'id, name, specialization, rating')
      .eq('id', data.assigned_technician_id)
      .maybeSingle();
    if (tech) technician = tech;
  }

  return {
    success: true,
    data: {
      ...data,
      service_label: SERVICE_TYPE_LABELS[data.service_type] || data.service_type,
      technician,
    },
  };
}

/** تعديل طلب موجود — حقول محدودة + قواعد انتقال آمنة */
async function handleUpdateRequest(supabase: any, payload: any, consumerId: string | null, caller: CallerCtx) {
  const { request_id, client_phone, updates } = payload;
  if (!request_id || !updates || typeof updates !== 'object') {
    return { success: false, error: 'request_id و updates مطلوبان' };
  }

  // جلب الطلب الحالي للتحقق
  const { data: current, error: fetchErr } = await supabase
    .from('maintenance_requests')
    .select('id, status, workflow_stage, workflow_stage_v2, client_phone, branch_id, company_id, created_by')
    .eq('id', request_id)
    .maybeSingle();

  if (fetchErr || !current) return { success: false, error: 'الطلب غير موجود' };
  if (!verifyCompanyScope(caller, current)) {
    return { success: false, error: 'الطلب غير موجود' };
  }
  // تعديل طلب عميل يتطلب هوية مُثبتة: موظف، مستهلك API موثق،
  // أو مستخدم مسجّل أنشأ الطلب أو يملك هاتفًا مؤكدًا يطابق هاتف الطلب.
  // رقم هاتف يرسله المتصل لا يكفي لإثبات الملكية.
  if (!caller.isStaff && !caller.isApiConsumer) {
    if (!caller.userId) {
      return { success: false, error: 'يجب تسجيل الدخول لتعديل الطلب' };
    }
    const ownsRequest = current.created_by === caller.userId
      || (!!caller.verifiedPhone && phonesMatch(caller.verifiedPhone, current.client_phone));
    if (!ownsRequest) return { success: false, error: 'غير مصرح بالوصول إلى هذا الطلب' };
  }

  // منع التعديل في المراحل النهائية (workflow_stage_v2 هو مصدر الحقيقة)
  const currentStage = current.workflow_stage_v2 ?? current.workflow_stage;
  if (TERMINAL_STAGES.has(currentStage)) {
    return { success: false, error: `لا يمكن تعديل طلب في حالة ${currentStage}` };
  }

  // فقط الحقول المسموحة من البوت
  const ALLOWED_FIELDS = ['description', 'location', 'priority', 'service_type', 'customer_notes', 'latitude', 'longitude', 'title'];
  const safeUpdates: Record<string, unknown> = {};
  for (const k of ALLOWED_FIELDS) {
    if (k in updates && updates[k] !== undefined && updates[k] !== null) {
      safeUpdates[k] = updates[k];
    }
  }

  // انتقال المرحلة ممنوع من هنا: workflow_stage_v2 هو مصدر الحقيقة
  // ويجب أن يمر أي انتقال عبر fn_transition_request_stage (مسار transition الرسمي).
  if (updates.workflow_stage) {
    return {
      success: false,
      error: 'انتقال المرحلة لا يتم عبر update_request — استخدم إجراء transition_stage الرسمي',
    };
  }

  if (Object.keys(safeUpdates).length === 0) {
    return { success: false, error: 'لا توجد حقول صالحة للتحديث' };
  }

  const { data, error } = await supabase
    .from('maintenance_requests')
    .update(safeUpdates)
    .eq('id', request_id)
    .select('id, request_number, status, workflow_stage')
    .maybeSingle();

  if (error) return { success: false, error: error.message };

  // audit
  await supabase.from('audit_logs').insert({
    action: 'BOT_UPDATE_REQUEST',
    table_name: 'maintenance_requests',
    record_id: request_id,
    new_values: { consumer_id: consumerId, fields: Object.keys(safeUpdates) },
  }).catch(() => {});

  return { success: true, data, message: 'تم تحديث الطلب بنجاح' };
}

/** إلغاء طلب */
async function handleCancelRequest(supabase: any, payload: any, consumerId: string | null, caller: CallerCtx) {
  const { request_id, reason } = payload;
  if (!request_id) return { success: false, error: 'request_id مطلوب' };

  const { data: current } = await supabase
    .from('maintenance_requests')
    .select('id, workflow_stage, workflow_stage_v2, client_phone, request_number, created_by, customer_id, company_id, branch_id')
    .eq('id', request_id)
    .maybeSingle();

  if (!current) return { success: false, error: 'الطلب غير موجود' };
  if (!verifyCompanyScope(caller, current)) return { success: false, error: 'الطلب غير موجود' };

  // الإلغاء يتطلب هوية مُثبتة: موظف ضمن شركته، مفتاح API يحمل صلاحية الإلغاء ضمن شركته،
  // أو مستخدم مسجّل أنشأ الطلب أو يملك هاتفًا مؤكدًا يطابقه. رقم هاتف يرسله المتصل لا يكفي.
  const denied = cancelDenial(caller, current);
  if (denied) return { success: false, error: denied };

  const stage = current.workflow_stage_v2 ?? current.workflow_stage;

  // إلغاء متكرر: نجاح idempotent بدون محاولة انتقال
  if (stage === 'cancelled') {
    return { success: true, message: `الطلب ${current.request_number} ملغى بالفعل` };
  }
  if (stage === 'closed' || stage === 'rejected') {
    return { success: false, error: `الطلب ${current.request_number} في حالة ${stage} ولا يمكن إلغاؤه` };
  }

  // الفاعل هو المستخدم المصادق أو المفوَّض للمفتاح؛ لا يُنتحل صاحب الطلب.
  const actorId = caller.actorId;

  // قانونية الانتقال تُحكم بـ fn_transition_request_stage + workflow_transitions + دور الفاعل
  const { data: transition, error } = await supabase.rpc('fn_transition_request_stage', {
    p_request_id: request_id,
    p_to_stage: 'cancelled',
    p_actor: actorId ?? null,
    p_reason: reason ? `إلغاء عبر البوت: ${reason}` : 'تم الإلغاء عبر البوت',
    p_metadata: {
      source: 'bot_gateway',
      consumer_id: consumerId,
      caller_is_staff: caller.isStaff,
      actor_id: actorId,
      delegated_actor_id: caller.actorId,
    },
  });

  if (error) return { success: false, error: error.message };
  if (transition && transition.success === false) {
    return { success: false, error: transition.error || 'تعذر إلغاء الطلب' };
  }

  if (reason) {
    await supabase
      .from('maintenance_requests')
      .update({ customer_notes: `إلغاء: ${reason}` })
      .eq('id', request_id);
  }

  await supabase.from('audit_logs').insert({
    action: 'BOT_CANCEL_REQUEST',
    table_name: 'maintenance_requests',
    record_id: request_id,
    new_values: { consumer_id: consumerId, reason },
  }).catch(() => {});

  return { success: true, message: `تم إلغاء الطلب ${current.request_number}` };
}

/** إضافة ملاحظة عميل بدون تغيير حالة */
async function handleAddNote(supabase: any, payload: any, consumerId: string | null, caller: CallerCtx) {
  const { request_id, note, client_phone } = payload;
  if (!request_id || !note) return { success: false, error: 'request_id و note مطلوبان' };

  const { data: current } = await supabase
    .from('maintenance_requests')
    .select('customer_notes, client_phone, company_id, branch_id, created_by')
    .eq('id', request_id)
    .maybeSingle();

  if (!current) return { success: false, error: 'الطلب غير موجود' };
  if (!verifyCompanyScope(caller, current)) return { success: false, error: 'الطلب غير موجود' };

  // الكتابة على طلب عميل تتطلب هوية مُثبتة: موظف، مستهلك API موثق،
  // أو مستخدم مسجّل أنشأ الطلب أو يملك هاتفًا مؤكدًا يطابق هاتف الطلب.
  // رقم هاتف يرسله المتصل لا يكفي لإثبات الملكية.
  if (!caller.isStaff && !caller.isApiConsumer) {
    if (!caller.userId) {
      return { success: false, error: 'يجب تسجيل الدخول لإضافة ملاحظة على الطلب' };
    }
    const ownsRequest = current.created_by === caller.userId
      || (!!caller.verifiedPhone && phonesMatch(caller.verifiedPhone, current.client_phone));
    if (!ownsRequest) return { success: false, error: 'غير مصرح بالوصول إلى هذا الطلب' };
  }

  const own = verifyOwnership(caller, client_phone ?? current.client_phone, current.client_phone);
  if (!own.ok) return { success: false, error: own.error };

  const stamp = new Date().toISOString();
  const newNotes = `${current.customer_notes || ''}\n[${stamp}] ${note.slice(0, 500)}`.trim();

  const { error } = await supabase
    .from('maintenance_requests')
    .update({ customer_notes: newNotes })
    .eq('id', request_id);

  if (error) return { success: false, error: error.message };

  await supabase.from('audit_logs').insert({
    action: 'BOT_ADD_NOTE',
    table_name: 'maintenance_requests',
    record_id: request_id,
    new_values: { consumer_id: consumerId },
  }).catch(() => {});

  return { success: true, message: 'تم إضافة الملاحظة' };
}

/** تعيين فني — يستدعي assign-technician-to-request للتعيين الذكي،
 *  أو يقبل technician_id لتعيين مباشر */
async function handleAssignTechnician(supabase: any, supabaseUrl: string, serviceKey: string, payload: any, caller: CallerCtx) {
  const { request_id, technician_id, auto } = payload;
  if (!request_id) return { success: false, error: 'request_id مطلوب' };

  // التعيين عملية تشغيلية: للموظفين ومستهلكي API الموثقين فقط
  const denied = assignDenial(caller);
  if (denied) return { success: false, error: denied };

  // تعيين تلقائي ذكي
  if (auto || !technician_id) {
    try {
      const resp = await fetch(`${supabaseUrl}/functions/v1/assign-technician-to-request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${serviceKey}` },
        body: JSON.stringify({ requestId: request_id, companyId: caller.isApiConsumer ? caller.companyId : undefined, branchId: caller.isApiConsumer ? caller.branchId : undefined }),
      });
      const result = await resp.json();
      if (!resp.ok) return { success: false, error: result.error || 'فشل التعيين التلقائي' };
      return {
        success: true,
        message: `تم تعيين الفني ${result.assigned_technician?.name} (تقييم ${result.assigned_technician?.rating})`,
        data: result,
      };
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  }

  // تعيين يدوي — يُوجَّه دائمًا عبر الدالة المحمية assign-technician-to-request
  try {
    const resp = await fetch(`${supabaseUrl}/functions/v1/assign-technician-to-request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${serviceKey}` },
      body: JSON.stringify({ requestId: request_id, technicianId: technician_id, companyId: caller.isApiConsumer ? caller.companyId : undefined, branchId: caller.isApiConsumer ? caller.branchId : undefined }),
    });
    const result = await resp.json();
    if (!resp.ok) return { success: false, error: result.error || 'فشل التعيين' };
    return {
      success: true,
      message: `تم تعيين الفني ${result.assigned_technician?.name ?? ''}`.trim(),
      data: result,
    };
  } catch (e: any) {
    return { success: false, error: e.message };
  }
}

/** قائمة فنيين متاحين (مع فلترة اختيارية بالتخصص/المدينة) */
async function handleListTechnicians(supabase: any, payload: any) {
  const { specialization, city_id, limit = 10 } = payload || {};

  let q = supabase
    .from('technicians')
    .select('id, name, specialization, rating, total_reviews, level, status, is_verified, city_id')
    .eq('is_active', true)
    .eq('is_verified', true)
    .order('rating', { ascending: false })
    .limit(Math.min(limit, 50));

  if (specialization) q = q.eq('specialization', specialization);
  if (city_id) q = q.eq('city_id', city_id);

  const { data, error } = await q;
  if (error) return { success: false, error: error.message };

  return { success: true, data: data || [] };
}

/** فئات/تصنيفات الصيانة */
async function handleListCategories(supabase: any) {
  const { data, error } = await supabase
    .from('maintenance_categories')
    .select('id, name, name_ar, slug, is_active')
    .eq('is_active', true)
    .order('name');

  // fallback: إن لم توجد categories, نرجع SERVICE_TYPE_LABELS
  if (error || !data || data.length === 0) {
    return {
      success: true,
      data: Object.entries(SERVICE_TYPE_LABELS).map(([key, label]) => ({ slug: key, name_ar: label, name: key })),
    };
  }
  return { success: true, data };
}

/** أقرب فرع لإحداثيات معينة (لمواقع موسسة العزب) */
async function handleFindNearestBranch(supabase: any, payload: any, caller: CallerCtx) {
  const { latitude, longitude, city } = payload || {};

  // لا بحث في فروع شركات أخرى: النطاق من هوية المتصل المحفوظة، لا من الطلب.
  const scope = branchScope(caller);
  if ('denied' in scope) return { success: false, error: scope.denied };
  let query = supabase
    .from('branches')
    .select('id, name, address, city, latitude, longitude, phone, opening_hours');
  if (scope.companyId) query = query.eq('company_id', scope.companyId);
  if (scope.branchId) query = query.eq('id', scope.branchId);
  const { data: branches, error } = await query;

  if (error) return { success: false, error: error.message };
  if (!branches || branches.length === 0) return { success: false, error: 'لا توجد فروع' };

  // فلترة بالمدينة لو مرسلة
  let filtered = branches;
  if (city) {
    const cityLower = city.toLowerCase();
    const cityMatches = branches.filter((b: any) =>
      b.city && (b.city.toLowerCase().includes(cityLower) || cityLower.includes(b.city.toLowerCase()))
    );
    if (cityMatches.length) filtered = cityMatches;
  }

  // حساب المسافة لو إحداثيات متوفرة
  if (typeof latitude === 'number' && typeof longitude === 'number') {
    const withDistance = filtered
      .filter((b: any) => b.latitude && b.longitude)
      .map((b: any) => {
        const R = 6371;
        const dLat = ((b.latitude - latitude) * Math.PI) / 180;
        const dLon = ((b.longitude - longitude) * Math.PI) / 180;
        const a = Math.sin(dLat / 2) ** 2 +
          Math.cos((latitude * Math.PI) / 180) * Math.cos((b.latitude * Math.PI) / 180) *
          Math.sin(dLon / 2) ** 2;
        const distance_km = 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        return { ...b, distance_km: Math.round(distance_km * 10) / 10 };
      })
      .sort((a: any, b: any) => a.distance_km - b.distance_km);

    return { success: true, data: withDistance.slice(0, 5) };
  }

  return { success: true, data: filtered.slice(0, 5) };
}

/** جمع/تحديث معلومات العميل (upsert في customer_profiles أو session) */
async function handleCollectCustomerInfo(supabase: any, payload: any, sessionId: string | undefined, caller: CallerCtx) {
  const { client_phone, client_name, client_email, location, latitude, longitude, preferred_branch_id, notes } = payload;

  if (!client_phone) return { success: false, error: 'client_phone مطلوب لتعريف العميل' };

  const phoneNorm = client_phone.replace(/\D/g, '');

  // بيانات عميل سابق تُعاد فقط لمتصل مُثبت الهوية: موظف، مستهلك API موثق،
  // أو مستخدم مسجّل هاتفه المؤكد هو نفس الرقم. رقم يرسله المتصل لا يكفي.
  const provenIdentity = caller.isStaff || caller.isApiConsumer
    || (!!caller.verifiedPhone && phonesMatch(caller.verifiedPhone, client_phone));
  let prior: { client_name?: string | null; client_email?: string | null; client_phone?: string | null; location?: string | null } | null = null;
  if (provenIdentity) {
    let priorQuery = supabase
      .from('maintenance_requests')
      .select('client_name, client_email, client_phone, location')
      .ilike('client_phone', `%${phoneNorm.slice(-9)}%`);
    if ((caller.isStaff || caller.isApiConsumer) && !caller.isGlobalStaff && caller.companyId) {
      priorQuery = priorQuery.eq('company_id', caller.companyId);
    }
    const { data } = await priorQuery.order('created_at', { ascending: false }).limit(1).maybeSingle();
    prior = data ?? null;
  }

  // جلسة البوت — حفظ السياق
  if (sessionId) {
    await supabase.from('bot_sessions').upsert({
      session_id: sessionId,
      client_phone: phoneNorm,
      context: {
        client_name: client_name || prior?.client_name,
        client_email: client_email || prior?.client_email,
        location: location || prior?.location,
        latitude, longitude, preferred_branch_id, notes,
        updated_at: new Date().toISOString(),
      },
    }, { onConflict: 'session_id' }).catch(() => {});
  }

  return {
    success: true,
    message: 'تم حفظ بيانات العميل في السياق',
    data: {
      is_returning_customer: !!prior,
      previous_data: prior || null,
      collected: { client_name, client_email, client_phone: phoneNorm, location, latitude, longitude },
    },
  };
}
