import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { normalizePhone } from "../_shared/phone.ts";
import { requestBelongsToPhone, hasKnownPhoneContact } from "../_shared/contact-authorization.ts";

/**
 * SMS Messaging via Twilio
 * ========================
 * هذه الوظيفة مخصصة فقط لإرسال رسائل SMS عبر Twilio
 * 
 * ملاحظة: WhatsApp يتم إرساله عبر Meta API مباشرة (send-whatsapp-meta)
 */

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

interface SMSMessageRequest {
  to: string;
  message: string;
  type?: 'sms' | 'whatsapp'; // للتوافق مع الطلبات القديمة
  requestId?: string;
}

// التحقق من طول الرسالة
function validateMessage(msg: string): boolean {
  const maxLength = 1600; // SMS limit
  return msg.length > 0 && msg.length <= maxLength;
}

serve(async (req) => {
  // Handle CORS preflight requests
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabase = createClient(supabaseUrl, supabaseKey);

    // المصادقة إلزامية
    let userId: string | null = null;
    const authHeader = req.headers.get('Authorization');
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const isServiceRole = authHeader && serviceKey && authHeader.replace('Bearer ', '') === serviceKey;

    if (!authHeader) {
      return new Response(
        JSON.stringify({ success: false, error: 'Unauthorized' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (!isServiceRole) {
      const token = authHeader.replace('Bearer ', '');
      const { data: { user }, error: authError } = await supabase.auth.getUser(token);
      if (authError || !user) {
        return new Response(
          JSON.stringify({ success: false, error: 'Unauthorized' }),
          { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
      userId = user.id;

      // AuthZ: only staff can send SMS via platform Twilio account
      const { data: rolesRows } = await supabase
        .from('user_roles')
        .select('role')
        .eq('user_id', user.id);
      const isStaff = !!rolesRows?.some((r: any) =>
        ['admin', 'owner', 'manager', 'dispatcher', 'staff'].includes(r.role)
      );
      if (!isStaff) {
        return new Response(
          JSON.stringify({ success: false, error: 'Forbidden: staff role required' }),
          { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      // Rate limiting
      const { data: recentMessages } = await supabase
        .from('message_logs')
        .select('created_at')
        .eq('metadata->>sender_id', userId)
        .gte('created_at', new Date(Date.now() - 60000).toISOString());

      if (recentMessages && recentMessages.length >= 10) {
        return new Response(
          JSON.stringify({ success: false, error: 'Rate limit exceeded. Maximum 10 messages per minute.' }),
          { status: 429, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
    }

    const twilioAccountSid = Deno.env.get('TWILIO_ACCOUNT_SID');
    const twilioAuthToken = Deno.env.get('TWILIO_AUTH_TOKEN');
    const twilioPhoneNumber = Deno.env.get('TWILIO_PHONE_NUMBER') || '+15557285727';

    if (!twilioAccountSid || !twilioAuthToken) {
      return new Response(
        JSON.stringify({ success: false, error: 'Missing Twilio credentials for SMS' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const requestData: SMSMessageRequest = await req.json();
    const { to, message, type = 'sms', requestId: rawRequestId } = requestData;

    // التحقق من نوع الرسالة - فقط SMS مدعوم
    if (type === 'whatsapp') {
      return new Response(
        JSON.stringify({ 
          success: false, 
          error: 'WhatsApp messages should use send-whatsapp-meta function instead',
          redirect: 'send-whatsapp-meta'
        }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (!to || !message) {
      return new Response(
        JSON.stringify({ success: false, error: 'Missing required fields: to, message' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log('📤 Sending SMS via Twilio');

    // تنسيق وتحقق موحّد عبر _shared/phone.ts
    const toNumber = normalizePhone(to);

    if (!toNumber) {
      return new Response(
        JSON.stringify({ success: false, error: 'Invalid phone number format. Use international format: +201234567890' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (!isServiceRole && !await hasKnownPhoneContact(supabase, toNumber)) {
      return new Response(
        JSON.stringify({ success: false, error: 'Recipient must be a saved UberFix contact' }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }

    // ربط الرسالة بطلب يتم فقط إذا كان المستلم هو صاحب ذلك الطلب؛
    // غير ذلك تُرسل الرسالة وتُسجَّل دون ربطها بطلب عميل آخر.
    const requestId = isServiceRole || await requestBelongsToPhone(supabase, rawRequestId, toNumber)
      ? rawRequestId
      : undefined;

    // التحقق من طول الرسالة
    if (!validateMessage(message)) {
      return new Response(
        JSON.stringify({ success: false, error: 'Message must be between 1 and 1600 characters' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // إعداد الطلب لـ Twilio
    const twilioUrl = `https://api.twilio.com/2010-04-01/Accounts/${twilioAccountSid}/Messages.json`;
    
    const formData: Record<string, string> = {
      To: toNumber,
      From: twilioPhoneNumber,
      Body: message,
      StatusCallback: `${supabaseUrl}/functions/v1/twilio-delivery-status`
    };

    // تحويل البيانات إلى URL-encoded
    const encodedData = Object.entries(formData)
      .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
      .join('&');

    // إرسال الطلب إلى Twilio
    const twilioResponse = await fetch(twilioUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Authorization': 'Basic ' + btoa(`${twilioAccountSid}:${twilioAuthToken}`)
      },
      body: encodedData
    });

    const twilioResult = await twilioResponse.json();

    if (!twilioResponse.ok) {
      console.error('❌ Twilio error:', twilioResult);
      
      // حفظ سجل الخطأ
      await supabase.from('message_logs').insert({
        request_id: requestId,
        recipient: toNumber,
        message_type: 'sms',
        message_content: message,
        provider: 'twilio',
        status: 'failed',
        error_message: twilioResult.message || 'Unknown error',
        metadata: {
          sender_id: userId,
          twilio_error: twilioResult
        }
      });

      return new Response(
        JSON.stringify({ success: false, error: twilioResult.message || 'Failed to send SMS' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log('✅ SMS sent successfully:', twilioResult.sid);

    // حفظ السجل في قاعدة البيانات
    const { error: dbError } = await supabase.from('message_logs').insert({
      request_id: requestId,
      recipient: toNumber,
      message_type: 'sms',
      message_content: message,
      provider: 'twilio',
      status: twilioResult.status,
      external_id: twilioResult.sid,
      sent_at: new Date().toISOString(),
      metadata: {
        sender_id: userId,
        price: twilioResult.price,
        price_unit: twilioResult.price_unit
      }
    });

    if (dbError) {
      console.error('⚠️ Failed to log message:', dbError);
    }

    return new Response(
      JSON.stringify({
        success: true,
        messageSid: twilioResult.sid,
        status: twilioResult.status,
        to: toNumber,
        type: 'sms',
        provider: 'twilio'
      }),
      {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200
      }
    );

  } catch (error) {
    console.error('Error in send-twilio-message (SMS):', error);
    return new Response(
      JSON.stringify({
        success: false,
        error: error instanceof Error ? error.message : String(error)
      }),
      {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 500
      }
    );
  }
});
