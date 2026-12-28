// PayTabs Egypt - Create Payment Session (Hosted Page)
// Public endpoint called from /track/{request_id}/invoice
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0';
import { inInvoiceScope, isFinanceWide } from '../_shared/invoice-scope.ts';
import { phonesMatch } from '../_shared/phone.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const PAYTABS_API_URL = 'https://secure-egypt.paytabs.com/payment/request';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    const body = await req.json();
    const request_id = body?.request_id;
    if (typeof request_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(request_id)) {
      return json({ error: 'رقم الطلب غير صالح' }, 400);
    }
    // منع إعادة التوجيه إلى مواقع خارجية بعد الدفع
    const ALLOWED_HOSTS = ['uberfix.alazab.com', 'uberfix.shop', 'www.uberfix.shop', 'uberfix.site', 'www.uberfix.site', 'uberfiix.lovable.app'];
    let return_url: string | undefined;
    try {
      if (body?.return_url) {
        const u = new URL(String(body.return_url));
        if (u.protocol === 'https:' && ALLOWED_HOSTS.includes(u.hostname)) return_url = u.toString();
      }
    } catch { /* ignore invalid url */ }

    const profileId = Deno.env.get('PAYTABS_PROFILE_ID');
    const serverKey = Deno.env.get('PAYTABS_SERVER_KEY');
    const currency = Deno.env.get('PAYTABS_CURRENCY') || 'EGP';
    if (!profileId || !serverKey) {
      return json({ error: 'PayTabs not configured' }, 500);
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    );

    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
    const authHeader = req.headers.get('Authorization') || '';
    const bearer = authHeader.match(/^Bearer\s+(.+)$/i)?.[1] || '';
    const isServiceRole = !!serviceKey && bearer === serviceKey;
    let callerPhone: string | null = null;
    let callerIsFinanceStaff = false;
    // المدير محصور في فواتير شركته أو التي أنشأها.
    let managerScope: { userId: string; companyId: string | null } | null = null;
    if (!isServiceRole) {
      const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
      const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
      if (!bearer || !supabaseUrl || !anonKey || bearer === anonKey) {
        return json({ error: 'يجب التحقق من رقم الهاتف قبل الدفع' }, 401);
      }
      const authClient = createClient(supabaseUrl, anonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data: authData, error: authError } = await authClient.auth.getUser(bearer);
      const caller = authData.user;
      if (authError || !caller) return json({ error: 'جلسة المستخدم غير صالحة' }, 401);
      callerPhone = caller.phone_confirmed_at ? (caller.phone ?? null) : null;
      const { data: roleRows } = await supabase
        .from('user_roles')
        .select('role')
        .eq('user_id', caller.id);
      const roleNames = (roleRows ?? []).map((row: { role: string }) => row.role);
      callerIsFinanceStaff = isFinanceWide(roleNames);
      if (!callerIsFinanceStaff && roleNames.includes('manager')) {
        const { data: profile } = await supabase.from('profiles').select('company_id').eq('id', caller.id).maybeSingle();
        managerScope = { userId: caller.id, companyId: profile?.company_id ?? null };
      }
    }

    // Fetch the invoice row directly (service role) — the public RPC returns a nested shape
    const { data: invoice, error: invErr } = await supabase
      .from('invoices')
      .select('id, invoice_number, status, amount, subtotal, total_amount, customer_name, customer_email, customer_phone, created_by')
      .eq('request_id', request_id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (invErr) {
      console.error('[paytabs-create] invoice lookup failed:', invErr.message);
      return json({ error: 'تعذر قراءة الفاتورة' }, 500);
    }
    if (!invoice) {
      return json({ error: 'لا توجد فاتورة مرتبطة بهذا الطلب' }, 404);
    }
    let managerAllowed = false;
    if (managerScope) {
      const { data: scopeRow } = await supabase
        .from('maintenance_requests').select('company_id').eq('id', request_id).maybeSingle();
      managerAllowed = inInvoiceScope(managerScope, { createdBy: invoice.created_by ?? null, companyId: scopeRow?.company_id ?? null });
    }
    if (!isServiceRole && !callerIsFinanceStaff && !managerAllowed) {
      const { data: request } = await supabase
        .from('maintenance_requests')
        .select('client_phone')
        .eq('id', request_id)
        .maybeSingle();
      const invoicePhone = invoice.customer_phone || request?.client_phone;
      if (!callerPhone || !phonesMatch(callerPhone, invoicePhone)) {
        return json({ error: 'لا يمكن الوصول إلى هذه الفاتورة' }, 404);
      }
    }
    if (invoice.status === 'paid') {
      return json({ error: 'الفاتورة مدفوعة بالفعل', already_paid: true }, 409);
    }
    if (invoice.status === 'cancelled') {
      return json({ error: 'هذه الفاتورة ملغاة' }, 409);
    }

    const amount = Number(invoice.total_amount ?? invoice.amount ?? invoice.subtotal ?? 0);
    if (!Number.isFinite(amount) || amount <= 0) {
      return json({ error: 'قيمة الفاتورة غير محددة بعد — برجاء التواصل مع الدعم لاستكمال التسعير' }, 400);
    }

    // Build cart_id (UF- prefix + invoice number + timestamp for uniqueness)
    const cartId = `UF-${invoice.invoice_number || invoice.id.slice(0, 8)}-${Date.now()}`;

    const projectRef = (Deno.env.get('SUPABASE_URL') || '').match(/https:\/\/([^.]+)/)?.[1];
    const callbackUrl = `https://${projectRef}.supabase.co/functions/v1/paytabs-callback`;
    const finalReturnUrl = return_url || `https://uberfix.alazab.com/track/${request_id}/invoice?payment=success`;

    const payload = {
      profile_id: Number(profileId),
      tran_type: 'sale',
      tran_class: 'ecom',
      cart_id: cartId,
      cart_description: `UberFix Invoice ${invoice.invoice_number || ''}`.trim(),
      cart_currency: currency,
      cart_amount: amount,
      callback: callbackUrl,
      return: finalReturnUrl,
      customer_details: {
        name: invoice.customer_name || 'Customer',
        email: invoice.customer_email || 'noreply@uberfix.shop',
        phone: invoice.customer_phone || '',
        street1: 'N/A',
        city: 'Cairo',
        state: 'CA',
        country: 'EG',
        zip: '00000',
      },
      hide_shipping: true,
    };

    const ptRes = await fetch(PAYTABS_API_URL, {
      method: 'POST',
      headers: {
        'Authorization': serverKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const ptJson = await ptRes.json();
    console.log('[paytabs-create] response:', JSON.stringify(ptJson));

    if (!ptRes.ok || !ptJson.redirect_url) {
      return json({ error: 'PayTabs request failed', details: ptJson }, 502);
    }

    // Persist transaction
    await supabase.from('payment_transactions').insert({
      invoice_id: invoice.id,
      request_id,
      cart_id: cartId,
      provider: 'paytabs',
      tran_ref: ptJson.tran_ref || null,
      amount,
      currency,
      status: 'pending',
      payment_url: ptJson.redirect_url,
      customer_name: invoice.customer_name,
      customer_email: invoice.customer_email,
      customer_phone: invoice.customer_phone,
      raw_response: ptJson,
    });

    return json({
      success: true,
      redirect_url: ptJson.redirect_url,
      tran_ref: ptJson.tran_ref,
      cart_id: cartId,
    });
  } catch (err) {
    console.error('[paytabs-create] error:', err);
    return json({ error: String((err as Error).message || err) }, 500);
  }
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}