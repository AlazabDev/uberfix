import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { Resend } from "https://esm.sh/resend@4.0.0";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";

const resend = new Resend(Deno.env.get("RESEND_API_KEY"));
const WHATSAPP_ACCESS_TOKEN = Deno.env.get("WHATSAPP_ACCESS_TOKEN");
const WHATSAPP_PHONE_NUMBER_ID = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID");

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

interface BookingRequest {
  full_name: string;
  email: string;
  phone: string;
  service_type: string;
  preferred_date: string;
  preferred_time: string;
  message?: string;
  booking_id: string;
}

function escHtml(input: unknown): string {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const serviceTypeLabels: Record<string, string> = {
  'maintenance': 'صيانة عامة',
  'ac': 'تكييف وتبريد',
  'electrical': 'كهرباء',
  'plumbing': 'سباكة',
  'consulting': 'استشارة فنية',
  'inspection': 'فحص ومعاينة',
  'other': 'أخرى',
};

// التنبيه يُرسل فقط لحجز أُنشئ للتو؛ معرّف حجز قديم لا يعيد تشغيله.
const BOOKING_ALERT_WINDOW_MS = 10 * 60 * 1000;

const handler = async (req: Request): Promise<Response> => {
  console.log("Received booking notification request");

  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // Public endpoint: clients pass only the booking_id. We re-fetch the row
    // server-side so attackers cannot trigger admin notifications with arbitrary
    // content. All interpolated values are HTML-escaped before use.
    const { booking_id } = await req.json() as { booking_id?: string };
    if (!booking_id || typeof booking_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(booking_id)) {
      return new Response(JSON.stringify({ error: 'Invalid booking_id' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }
    const admin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    );
    const { data: booking, error: fetchErr } = await admin
      .from('consultation_bookings')
      .select('id, full_name, email, phone, service_type, preferred_date, preferred_time, message, created_at')
      .eq('id', booking_id)
      .maybeSingle();
    // رد موحّد لا يكشف وجود الحجز من عدمه.
    const createdAtMs = booking ? Date.parse(booking.created_at) : NaN;
    if (fetchErr || !booking || !Number.isFinite(createdAtMs) || Date.now() - createdAtMs > BOOKING_ALERT_WINDOW_MS) {
      return new Response(JSON.stringify({ success: true, already_processed: true }), {
        status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // The existing unique source key makes public retries idempotent across edge workers.
    const { data: notificationClaim, error: claimError } = await admin
      .from('communication_logs')
      .insert({
        channel: 'email',
        direction: 'outbound',
        message_type: 'consultation_booking_notification',
        title: 'Consultation booking notification',
        content: 'One-time internal alert for a consultation booking',
        status: 'sending',
        source_type: 'public_consultation_booking_notification_v1',
        source_id: booking.id,
        metadata: { booking_id: booking.id },
      })
      .select('id')
      .single();

    if (claimError?.code === '23505') {
      return new Response(JSON.stringify({ success: true, already_processed: true }), {
        status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }
    if (claimError || !notificationClaim) {
      console.error('Unable to claim booking notification:', claimError?.message);
      return new Response(JSON.stringify({ error: 'Unable to queue booking notification' }), {
        status: 503, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }
    (booking as any).booking_id = booking.id;

    const serviceName = serviceTypeLabels[booking.service_type] || booking.service_type;
    const safe = {
      full_name: escHtml(booking.full_name),
      email: escHtml(booking.email),
      phone: escHtml(booking.phone),
      preferred_date: escHtml(booking.preferred_date),
      preferred_time: escHtml(booking.preferred_time),
      message: booking.message ? escHtml(booking.message) : '',
      booking_id: escHtml(booking.id),
      serviceName: escHtml(serviceName),
    };
    
    // Send email to admin
    console.log("Sending email to admin...");
    const emailResponse = await resend.emails.send({
      from: "UberFix <onboarding@resend.dev>",
      to: ["admin@alazab.com"],
      subject: `📅 طلب حجز استشارة جديد - ${safe.full_name}`,
      html: `
        <!DOCTYPE html>
        <html dir="rtl" lang="ar">
        <head>
          <meta charset="UTF-8">
          <style>
            body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background: #f5f5f5; margin: 0; padding: 20px; }
            .container { max-width: 600px; margin: 0 auto; background: white; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 20px rgba(0,0,0,0.1); }
            .header { background: linear-gradient(135deg, #1a4b8c 0%, #0b1e36 100%); color: white; padding: 30px; text-align: center; }
            .header h1 { margin: 0; font-size: 24px; }
            .content { padding: 30px; }
            .info-row { display: flex; padding: 15px 0; border-bottom: 1px solid #eee; }
            .info-label { font-weight: bold; color: #666; width: 140px; flex-shrink: 0; }
            .info-value { color: #333; }
            .message-box { background: #f8f9fa; padding: 15px; border-radius: 8px; margin-top: 15px; border-right: 4px solid #f5bf23; }
            .footer { background: #f8f9fa; padding: 20px; text-align: center; color: #666; font-size: 12px; }
            .badge { display: inline-block; background: #f5bf23; color: #1a4b8c; padding: 5px 15px; border-radius: 20px; font-weight: bold; }
          </style>
        </head>
        <body>
          <div class="container">
            <div class="header">
              <h1>🔧 طلب حجز استشارة جديد</h1>
              <p style="margin: 10px 0 0 0; opacity: 0.9;">UberFix - إدارة المنشآت والصيانة</p>
            </div>
            <div class="content">
              <div style="text-align: center; margin-bottom: 20px;">
                <span class="badge">${safe.serviceName}</span>
              </div>
              
              <div class="info-row">
                <span class="info-label">👤 الاسم:</span>
                <span class="info-value">${safe.full_name}</span>
              </div>
              <div class="info-row">
                <span class="info-label">📧 البريد:</span>
                <span class="info-value">${safe.email}</span>
              </div>
              <div class="info-row">
                <span class="info-label">📱 الهاتف:</span>
                <span class="info-value">${safe.phone}</span>
              </div>
              <div class="info-row">
                <span class="info-label">📅 التاريخ:</span>
                <span class="info-value">${safe.preferred_date}</span>
              </div>
              <div class="info-row">
                <span class="info-label">🕐 الوقت:</span>
                <span class="info-value">${safe.preferred_time}</span>
              </div>
              
              ${booking.message ? `
                <div class="message-box">
                  <strong>💬 الرسالة:</strong>
                  <p style="margin: 10px 0 0 0;">${safe.message}</p>
                </div>
              ` : ''}
              
              <div style="margin-top: 25px; text-align: center;">
                <p style="color: #666;">رقم الحجز: <strong>${safe.booking_id}</strong></p>
              </div>
            </div>
            <div class="footer">
              <p>تم استلام هذا الطلب عبر موقع UberFix</p>
              <p>© ${new Date().getFullYear()} UberFix - جميع الحقوق محفوظة</p>
            </div>
          </div>
        </body>
        </html>
      `,
    });

    console.log("Email sent:", JSON.stringify(emailResponse));

    // Send WhatsApp notification
    let whatsappResult = { success: false, message: "WhatsApp not configured" };
    
    if (WHATSAPP_ACCESS_TOKEN && WHATSAPP_PHONE_NUMBER_ID) {
      console.log("Sending WhatsApp notification...");
      
      const whatsappMessage = `🔔 *طلب حجز استشارة جديد*

👤 *الاسم:* ${safe.full_name}
📧 *البريد:* ${safe.email}
📱 *الهاتف:* ${safe.phone}
🔧 *الخدمة:* ${safe.serviceName}
📅 *التاريخ:* ${safe.preferred_date}
🕐 *الوقت:* ${safe.preferred_time}
${booking.message ? `\n💬 *الرسالة:* ${safe.message}` : ''}

📋 *رقم الحجز:* ${safe.booking_id}`;

      try {
        const whatsappResponse = await fetch(
          `https://graph.facebook.com/v18.0/${WHATSAPP_PHONE_NUMBER_ID}/messages`,
          {
            method: "POST",
            headers: {
              "Authorization": `Bearer ${WHATSAPP_ACCESS_TOKEN}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              messaging_product: "whatsapp",
              to: "15557285727",
              type: "text",
              text: { body: whatsappMessage },
            }),
          }
        );

        const whatsappData = await whatsappResponse.json();
        console.log("WhatsApp response:", JSON.stringify(whatsappData));
        
        whatsappResult = {
          success: whatsappResponse.ok,
          message: whatsappResponse.ok ? "WhatsApp sent successfully" : whatsappData.error?.message || "Failed",
        };
      } catch (whatsappError) {
        console.error("WhatsApp error:", whatsappError);
        whatsappResult = { success: false, message: String(whatsappError) };
      }
    }

    const deliverySucceeded = !emailResponse?.error &&
      (!(WHATSAPP_ACCESS_TOKEN && WHATSAPP_PHONE_NUMBER_ID) || whatsappResult.success);
    const { error: logUpdateError } = await admin
      .from('communication_logs')
      .update({
        status: deliverySucceeded ? 'sent' : 'failed',
        sent_at: deliverySucceeded ? new Date().toISOString() : null,
        error_message: deliverySucceeded ? null : 'One or more internal notification channels failed',
      })
      .eq('id', notificationClaim.id);
    if (logUpdateError) console.error('Unable to update booking notification log:', logUpdateError.message);

    return new Response(
      JSON.stringify({
        success: true,
        email: emailResponse,
        whatsapp: whatsappResult,
      }),
      {
        status: 200,
        headers: { "Content-Type": "application/json", ...corsHeaders },
      }
    );
  } catch (error: any) {
    console.error("Error in send-booking-notification:", error);
    return new Response(
      JSON.stringify({ error: error.message }),
      {
        status: 500,
        headers: { "Content-Type": "application/json", ...corsHeaders },
      }
    );
  }
};

serve(handler);
