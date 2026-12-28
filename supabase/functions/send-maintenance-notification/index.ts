import { cleanAppointmentFields, storedAppointmentFields } from './appointment-fields.ts';
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { Resend } from "https://esm.sh/resend@4.0.0";
import * as React from "https://esm.sh/react@18.3.1";
import { renderAsync } from "https://esm.sh/@react-email/components@0.0.22";
import { MaintenanceStatusEmail } from "./_templates/maintenance-status.tsx";

/**
 * Event-Driven Notification System
 * مربوط بدورة حياة طلب الصيانة - UberFix Maintenance Timeline
 * 
 * القاعدة الحاكمة: كل تغيير حالة مؤثّر على العميل = إشعار واحد فقط
 */

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// ==========================================
// Types & Interfaces
// ==========================================
type NotificationChannel = 'email' | 'whatsapp';
type NotificationStatus = 'received' | 'reviewed' | 'scheduled' | 'on_the_way' | 'in_progress' | 'completed' | 'closed';

interface NotificationRequest {
  request_id: string;
  event_type?: string;
  old_status?: string;
  new_status?: string;
  old_stage?: string;
  new_stage?: string;
  scheduled_date?: string;
  scheduled_time?: string;
  technician_name?: string;
  message?: string;
  send_whatsapp?: boolean;
  send_sms?: boolean;
  send_email?: boolean;
}

interface NotificationTemplate {
  status: NotificationStatus;
  channels: NotificationChannel[];
  email?: {
    subject: string;
    bodyTemplate: string;
    buttonText: string;
  };
  whatsapp?: {
    template: string;
    buttonText: string;
  };
}

// ==========================================
// Notification Templates - Based on UberFix Timeline
// ==========================================
const NOTIFICATION_TEMPLATES: Record<NotificationStatus, NotificationTemplate> = {
  received: {
    status: 'received',
    channels: ['whatsapp', 'email'],
    whatsapp: {
      template: `مرحباً {{customer_name}} 👋
أهلاً بك في عائلة *UberFix* 🌟

✅ تم استلام طلبك بنجاح وسجّلناه باسمك.

━━━━━━━━━━━━━
📌 *رقم الطلب:* {{order_id}}
🛠 *نوع الخدمة:* {{title}}
📅 *تاريخ التسجيل:* {{created_date}}
━━━━━━━━━━━━━

سيتم التواصل معك خلال *15 دقيقة* لمراجعة التفاصيل وتعيين فني متخصص.

🔗 *تتبّع الطلب لحظة بلحظة:*
{{track_url}}

📞 للاستفسار: +1-555-728-5727

فريق UberFix معك دائماً 💙`,
      buttonText: 'تتبّع الطلب',
    },
    email: {
      subject: 'تم استلام طلب الصيانة - {{order_id}}',
      bodyTemplate: `مرحبًا {{customer_name}}،

أهلاً بك في عائلة UberFix 🌟

تم استلام طلب الصيانة الخاص بك بنجاح. سيقوم فريقنا بمراجعته وتعيين فني متخصص خلال 15 دقيقة.

تفاصيل الطلب:
• رقم الطلب: {{order_id}}
• نوع الخدمة: {{title}}
• تاريخ التسجيل: {{created_date}}

يمكنك متابعة حالة طلبك من خلال الرابط أدناه.`,
      buttonText: 'تتبّع طلب الصيانة',
    },
  },

  reviewed: {
    status: 'reviewed',
    channels: ['whatsapp', 'email'],
    whatsapp: {
      template: `مرحباً {{customer_name}} 👋

📝 *تحديث على طلبك:*
تمت مراجعة الطلب وتم تعيين الفني المختص.

━━━━━━━━━━━━━
📌 *رقم الطلب:* {{order_id}}
👨‍🔧 *الفني المُعيَّن:* {{technician_name}}
📞 *للتواصل المباشر:* {{technician_phone}}
━━━━━━━━━━━━━

سيتواصل معك الفني قريباً لتحديد موعد مناسب للزيارة.

🔗 *عرض تفاصيل الطلب:*
{{track_url}}

شكراً لثقتك في UberFix 💙`,
      buttonText: 'عرض الحالة',
    },
    email: {
      subject: 'تمت مراجعة طلب الصيانة - {{order_id}}',
      bodyTemplate: `مرحبًا {{customer_name}}،

تمت مراجعة طلب الصيانة الخاص بك وتم تعيين الفني المتخصص.

• رقم الطلب: {{order_id}}
• الفني: {{technician_name}}
• هاتف الفني: {{technician_phone}}

سيتواصل معك الفني قريباً لتحديد موعد الزيارة.`,
      buttonText: 'عرض حالة الطلب',
    },
  },

  scheduled: {
    status: 'scheduled',
    channels: ['whatsapp', 'email'],
    whatsapp: {
      template: `مرحباً {{customer_name}} 👋

🗓 *تأكيد موعد الزيارة*

━━━━━━━━━━━━━
📌 *رقم الطلب:* {{order_id}}
👨‍🔧 *الفني:* {{technician_name}}
📅 *التاريخ:* {{date}}
⏰ *الوقت:* {{time}}
📍 *العنوان:* {{address}}
━━━━━━━━━━━━━

✨ سيصلك إشعار قبل وصول الفني بـ 30 دقيقة.

🔗 *إدارة الموعد أو التغيير:*
{{track_url}}

📞 لتعديل الموعد: +1-555-728-5727

UberFix - في خدمتك 💙`,
      buttonText: 'إدارة الموعد',
    },
    email: {
      subject: 'تم تحديد موعد الصيانة - {{order_id}}',
      bodyTemplate: `مرحبًا {{customer_name}}،

تم تحديد موعد زيارة الفني لطلبك:

• رقم الطلب: {{order_id}}
• الفني: {{technician_name}}
• التاريخ: {{date}}
• الوقت: {{time}}
• العنوان: {{address}}

سيصلك تنبيه قبل وصول الفني بـ 30 دقيقة.`,
      buttonText: 'عرض / تغيير الموعد',
    },
  },

  on_the_way: {
    status: 'on_the_way',
    channels: ['whatsapp'],
    whatsapp: {
      template: `مرحباً {{customer_name}} 👋

🚚 *الفني في الطريق إليك الآن!*

━━━━━━━━━━━━━
👨‍🔧 *الفني:* {{technician_name}}
📞 *هاتف الفني:* {{technician_phone}}
⏱ *الوصول المتوقع:* خلال 15-30 دقيقة
📌 *رقم الطلب:* {{order_id}}
━━━━━━━━━━━━━

💡 *تذكير:*
• تأكد من تواجدك في الموقع
• جهّز وصولاً سهلاً للفني
• احتفظ بهاتفك قريباً

🔗 *تتبّع الفني مباشرة:*
{{track_url}}

UberFix معك في كل خطوة 💙`,
      buttonText: 'تتبّع الفني',
    },
  },

  in_progress: {
    status: 'in_progress',
    channels: ['whatsapp'],
    whatsapp: {
      template: `مرحباً {{customer_name}} 👋

🛠 *بدأ تنفيذ أعمال الصيانة*

الفني *{{technician_name}}* يعمل الآن على حل المشكلة بإذن الله.

━━━━━━━━━━━━━
📌 *رقم الطلب:* {{order_id}}
🛠 *الخدمة:* {{title}}
👨‍🔧 *الفني:* {{technician_name}}
━━━━━━━━━━━━━

سنبقيك على اطلاع بكل تحديث ونرسل لك الفاتورة فور الانتهاء.

🔗 *متابعة التنفيذ:*
{{track_url}}

UberFix - الجودة أولاً 💙`,
      buttonText: 'التواصل مع الفني',
    },
  },

  completed: {
    status: 'completed',
    channels: ['whatsapp', 'email'],
    whatsapp: {
      template: `مرحباً {{customer_name}} 🎉

✅ *تم الانتهاء من أعمال الصيانة بنجاح*

━━━━━━━━━━━━━
📌 *رقم الطلب:* {{order_id}}
👨‍🔧 *تم بواسطة:* {{technician_name}}
💰 *التكلفة:* {{cost}} ج.م
━━━━━━━━━━━━━

يرجى:
1️⃣ مراجعة الأعمال المُنفّذة
2️⃣ عرض وتحميل الفاتورة
3️⃣ تقييم تجربتك معنا ⭐

📄 *عرض/تحميل الفاتورة:*
{{invoice_url}}

🔗 *تفاصيل الطلب والتقييم:*
{{track_url}}

شكراً لثقتك الغالية في UberFix 💙`,
      buttonText: 'اعتماد الإغلاق',
    },
    email: {
      subject: 'تم الانتهاء من أعمال الصيانة - {{order_id}}',
      bodyTemplate: `مرحبًا {{customer_name}}،

تم الانتهاء من أعمال الصيانة بنجاح.

تفاصيل التنفيذ:
• رقم الطلب: {{order_id}}
• الفني: {{technician_name}}
• التكلفة الإجمالية: {{cost}} ج.م

يمكنك:
• عرض وتحميل الفاتورة الإلكترونية
• تقييم تجربتك مع الفني
• مشاركة ملاحظاتك معنا

شكراً لاختيارك UberFix.`,
      buttonText: 'اعتماد الإغلاق',
    },
  },

  closed: {
    status: 'closed',
    channels: ['whatsapp', 'email'],
    whatsapp: {
      template: `{{customer_name}} العزيز 🌟

🏁 *تم إغلاق طلبك بنجاح*
شكراً لك من القلب على ثقتك الغالية في *UberFix* 🙏

━━━━━━━━━━━━━
📌 *رقم الطلب:* {{order_id}}
✅ *الحالة:* مكتمل ومُغلق
━━━━━━━━━━━━━

⭐ *رأيك يهمنا!*
قيّم تجربتك في 30 ثانية وساعدنا على تحسين خدماتنا:
{{track_url}}

📄 *تحميل الفاتورة:*
{{invoice_url}}

🎁 *عرض خاص لك:*
خصم 10% على طلبك القادم - استخدم الكود: *THANKS10*

نتطلّع لخدمتك دائماً 💙
UberFix - عائلة واحدة`,
      buttonText: 'تقييم الخدمة',
    },
    email: {
      subject: 'تم إغلاق طلب الصيانة - {{order_id}}',
      bodyTemplate: `مرحبًا {{customer_name}}،

تم إغلاق طلبك بنجاح. شكراً لك على ثقتك في UberFix.

• رقم الطلب: {{order_id}}
• الحالة: مكتمل ومُغلق

رأيك يهمنا - قيّم تجربتك في 30 ثانية وساعدنا على تحسين خدماتنا.

🎁 عرض خاص: خصم 10% على طلبك القادم - استخدم الكود THANKS10

نتطلّع لخدمتك دائماً.`,
      buttonText: 'تقييم الخدمة',
    },
  },
};

// ==========================================
// Mapping Functions
// ==========================================
const stageToNotificationStatus = (stage: string): NotificationStatus | null => {
  const mapping: Record<string, NotificationStatus> = {
    'submitted': 'received',
    'acknowledged': 'reviewed',
    'assigned': 'reviewed',
    'scheduled': 'scheduled',
    'on_site': 'on_the_way',
    'in_progress': 'in_progress',
    'inspection': 'in_progress',
    'work_started': 'in_progress',
    'completed': 'completed',
    'closed': 'closed',
    'paid': 'closed',
  };
  return mapping[stage] || null;
};

// Stages that don't trigger notifications
const SILENT_STAGES = ['draft', 'waiting_parts', 'on_hold', 'cancelled', 'billed', 'rejected'];

// ==========================================
// Helper Functions
// ==========================================
const buildTrackUrl = (orderId: string): string => {
  const baseUrl = Deno.env.get('PUBLIC_SITE_URL') || 'https://uberfix.shop';
  return `${baseUrl}/track/${orderId}`;
};

const buildInvoiceUrl = (orderId: string): string => {
  const baseUrl = Deno.env.get('PUBLIC_SITE_URL') || 'https://uberfix.shop';
  return `${baseUrl}/track/${orderId}/invoice`;
};

const buildCallLink = (): string => 'tel:+15557285727';

const replaceVariables = (template: string, vars: Record<string, string>): string => {
  let result = template;
  Object.entries(vars).forEach(([key, value]) => {
    result = result.replace(new RegExp(`\\{\\{${key}\\}\\}`, 'g'), value || '');
  });
  return result;
};

const formatPhoneNumber = (phone: string): string => {
  let cleaned = phone.replace(/\D/g, '');
  if (cleaned.startsWith('0')) {
    cleaned = '20' + cleaned.substring(1);
  }
  if (!cleaned.startsWith('+')) {
    cleaned = '+' + cleaned;
  }
  return cleaned;
};

// ==========================================
// All Stages for Timeline Display
// ==========================================
const ALL_STAGES = [
  { key: 'received', label: 'تم استلام الطلب' },
  { key: 'reviewed', label: 'تمت المراجعة' },
  { key: 'scheduled', label: 'تم تحديد الموعد' },
  { key: 'on_the_way', label: 'الفني في الطريق' },
  { key: 'in_progress', label: 'جاري التنفيذ' },
  { key: 'completed', label: 'تم الانتهاء' },
  { key: 'closed', label: 'تم الإغلاق' },
];

const getStageIndex = (status: NotificationStatus): number => {
  return ALL_STAGES.findIndex(s => s.key === status);
};

// ==========================================
// Send Email via Resend with React Email
// ==========================================
const sendEmail = async (
  to: string,
  subject: string,
  customerName: string,
  orderId: string,
  currentStatus: NotificationStatus,
  statusLabel: string,
  statusMessage: string,
  buttonText: string,
  trackUrl: string,
  scheduledDate?: string,
  scheduledTime?: string,
  lifecycleData?: Array<{ status: string; created_at: string }>
): Promise<{ success: boolean; error?: string }> => {
  try {
    const resendApiKey = Deno.env.get('RESEND_API_KEY');
    if (!resendApiKey) {
      console.log('⚠️ RESEND_API_KEY not configured, skipping email');
      return { success: false, error: 'Email not configured' };
    }

    const resend = new Resend(resendApiKey);
    
    // Build stages with completion status
    const currentStageIndex = getStageIndex(currentStatus);
    const stages = ALL_STAGES.map((stage, index) => {
      // Find lifecycle entry for this stage
      const lifecycleEntry = lifecycleData?.find(l => {
        const mappedStatus = stageToNotificationStatus(l.status);
        return mappedStatus === stage.key;
      });
      
      return {
        key: stage.key,
        label: stage.label,
        isCompleted: index < currentStageIndex,
        isCurrent: index === currentStageIndex,
        timestamp: lifecycleEntry 
          ? new Date(lifecycleEntry.created_at).toLocaleString('ar-EG', {
              month: 'short',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit'
            })
          : undefined
      };
    });

    // Render React Email template
    const html = await renderAsync(
      React.createElement(MaintenanceStatusEmail, {
        customerName,
        orderId,
        trackUrl,
        currentStatus,
        statusLabel,
        statusMessage,
        buttonText,
        scheduledDate,
        scheduledTime,
        stages,
      })
    );

    const result = await resend.emails.send({
      from: 'UberFix <noreply@uberfix.shop>',
      to: [to],
      subject: subject,
      html,
    });

    console.log('✅ Email sent successfully:', result);
    return { success: true };
  } catch (error: unknown) {
    console.error('❌ Email send error:', error);
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
};

// ==========================================
// Approved Meta Template Mapping per Lifecycle Stage
// خريطة كل مرحلة من 15 مرحلة → قالب معتمد من Meta
// ==========================================
interface MetaTemplateMapping {
  name: string;
  language: string;
  bodyParams: string[]; // ordered values for {{1}}, {{2}}, ...
  buttonUrlParam?: string; // for URL buttons with dynamic suffix
  flowToken?: string; // for FLOW buttons
  flowActionData?: Record<string, any>;
}

const buildTemplateForStatus = (
  status: NotificationStatus,
  vars: { customer_name: string; order_id: string; technician_name?: string; date?: string; time?: string; track_url: string; address?: string }
): MetaTemplateMapping | null => {
  const addr = vars.address || 'موقعك';
  switch (status) {
    case 'received':
      // requests (ar): مرحبًا {{1}}، تم تسليم طلبك {{2}} بنجاح. — نستخدمه كإيصال استلام طلب
      return { name: 'requests', language: 'ar', bodyParams: [vars.customer_name, vars.order_id] };
    case 'reviewed':
      // appointment_scheduling (ar): {{1}} name, {{2}} address, {{3}} date, {{4}} from, {{5}} to
      return {
        name: 'appointment_scheduling',
        language: 'ar',
        bodyParams: [
          vars.customer_name,
          addr,
          vars.date || 'قريباً',
          vars.time || '10:00 ص',
          '2:00 م',
        ],
      };
    case 'scheduled':
      return {
        name: 'appointment_scheduling',
        language: 'ar',
        bodyParams: [
          vars.customer_name,
          addr,
          vars.date || 'قريباً',
          vars.time || '10:00 ص',
          '2:00 م',
        ],
      };
    case 'on_the_way':
      // technician_arrival (ar): {{1}} name, {{2}} ETA
      return { name: 'technician_arrival', language: 'ar', bodyParams: [vars.customer_name, '15 دقيقة'] };
    case 'in_progress':
      // إعادة استخدام requests كإشعار تقدم
      return { name: 'requests', language: 'ar', bodyParams: [vars.customer_name, vars.order_id] };
    case 'completed':
      // azord (ar): header ثابت "تم توصيل الطلب", body {{1}} name {{2}} order, URL button {{1}}=path
      return {
        name: 'azord',
        language: 'ar',
        bodyParams: [vars.customer_name, vars.order_id],
        buttonUrlParam: `track/${vars.order_id}`,
      };
    case 'closed':
      // azfed (ar) feedback FLOW
      return {
        name: 'azfed',
        language: 'ar',
        bodyParams: ['UberFix', 'خدماتنا', 'استبيان', 'الزيارة'],
        flowToken: `feedback_${vars.order_id}`,
        flowActionData: { request_id: vars.order_id },
      };
    default:
      return null;
  }
};

// ==========================================
// Send WhatsApp via Meta Graph API using APPROVED TEMPLATES
// ==========================================
const sendWhatsApp = async (
  supabase: any,
  to: string,
  message: string,
  requestId: string,
  notificationStage?: string,
  templateMapping?: MetaTemplateMapping | null
): Promise<{ success: boolean; error?: string }> => {
  try {
    const accessToken = Deno.env.get('WHATSAPP_ACCESS_TOKEN');
    const phoneNumberId = Deno.env.get('WHATSAPP_PHONE_NUMBER_ID');

    if (!accessToken || !phoneNumberId) {
      console.log('⚠️ Meta WhatsApp credentials not configured, skipping WhatsApp');
      return { success: false, error: 'WhatsApp not configured' };
    }

    const formattedTo = formatPhoneNumber(to);

    // Build payload — prefer approved template; fallback to text only inside 24h window
    let body: Record<string, any>;
    if (templateMapping) {
      const components: any[] = [];
      if (templateMapping.bodyParams.length > 0) {
        components.push({
          type: 'body',
          parameters: templateMapping.bodyParams.map((p) => ({ type: 'text', text: String(p) })),
        });
      }
      // URL button with dynamic param
      if (templateMapping.buttonUrlParam) {
        components.push({
          type: 'button',
          sub_type: 'url',
          index: '0',
          parameters: [{ type: 'text', text: templateMapping.buttonUrlParam }],
        });
      }
      // FLOW button
      if (templateMapping.flowToken) {
        components.push({
          type: 'button',
          sub_type: 'flow',
          index: '0',
          parameters: [{
            type: 'action',
            action: {
              flow_token: templateMapping.flowToken,
              flow_action_data: templateMapping.flowActionData || {},
            },
          }],
        });
      }
      body = {
        messaging_product: 'whatsapp',
        to: formattedTo,
        type: 'template',
        template: {
          name: templateMapping.name,
          language: { code: templateMapping.language },
          components,
        },
      };
    } else {
      body = {
        messaging_product: 'whatsapp',
        to: formattedTo,
        type: 'text',
        text: { body: message },
      };
    }

    const response = await fetch(
      `https://graph.facebook.com/v18.0/${phoneNumberId}/messages`,
      {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      }
    );

    const result = await response.json();

    if (response.ok) {
      const messageId = result.messages?.[0]?.id;
      console.log(`✅ WhatsApp ${templateMapping ? `template[${templateMapping.name}]` : 'text'} sent:`, messageId);

      await supabase.from('message_logs').insert({
        request_id: requestId,
        recipient: formattedTo,
        message_content: message,
        message_type: 'whatsapp',
        provider: 'meta',
        status: 'sent',
        external_id: messageId,
        sent_at: new Date().toISOString(),
        notification_stage: notificationStage || null,
        metadata: {
          type: 'notification',
          trigger: 'status_change',
          stage: notificationStage,
          template: templateMapping?.name || null,
          params: templateMapping?.bodyParams || null,
        },
      });

      return { success: true };
    } else {
      console.error('❌ WhatsApp send failed via Meta:', JSON.stringify(result));
      // Log failure for diagnostics
      await supabase.from('message_logs').insert({
        request_id: requestId,
        recipient: formattedTo,
        message_content: message,
        message_type: 'whatsapp',
        provider: 'meta',
        status: 'failed',
        sent_at: new Date().toISOString(),
        notification_stage: notificationStage || null,
        metadata: {
          error: result.error || result,
          template: templateMapping?.name || null,
        },
      });
      return { success: false, error: result.error?.message || 'Failed to send' };
    }
  } catch (error: unknown) {
    console.error('❌ WhatsApp send error:', error);
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
};

// ==========================================
// Send SMS as Fallback
// ==========================================
const sendSMS = async (
  supabase: any,
  to: string,
  message: string,
  requestId: string
): Promise<{ success: boolean; error?: string }> => {
  try {
    const accountSid = Deno.env.get('TWILIO_ACCOUNT_SID');
    const authToken = Deno.env.get('TWILIO_AUTH_TOKEN');
    const fromNumber = Deno.env.get('TWILIO_PHONE_NUMBER');

    if (!accountSid || !authToken || !fromNumber) {
      return { success: false, error: 'SMS not configured' };
    }

    const formattedTo = formatPhoneNumber(to);
    // Truncate for SMS
    const smsMessage = message.replace(/\n+/g, ' ').substring(0, 160);

    const formData = new URLSearchParams();
    formData.append('To', formattedTo);
    formData.append('From', fromNumber);
    formData.append('Body', smsMessage);

    const response = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`,
      {
        method: 'POST',
        headers: {
          'Authorization': 'Basic ' + btoa(`${accountSid}:${authToken}`),
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: formData,
      }
    );

    const result = await response.json();

    if (response.ok) {
      console.log('✅ SMS sent:', result.sid);
      
      await supabase.from('message_logs').insert({
        request_id: requestId,
        recipient: formattedTo,
        message_content: smsMessage,
        message_type: 'sms',
        provider: 'twilio',
        status: 'sent',
        external_id: result.sid,
        sent_at: new Date().toISOString(),
      });

      return { success: true };
    } else {
      return { success: false, error: result.message };
    }
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
};

// ==========================================
// Main Handler
// ==========================================
const handler = async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // Only trusted internal calls or authenticated operational staff may trigger outbound notifications.
    const authHeader = req.headers.get('Authorization');
    if (!authHeader?.startsWith('Bearer ')) {
      return new Response(
        JSON.stringify({ success: false, error: 'Unauthorized' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabase = createClient(supabaseUrl, supabaseKey);
    const token = authHeader.slice(7);
    const isServiceRole = token === supabaseKey;
    let callerCompanyId: string | null = null;
    let isGlobalAdmin = false;
    if (!isServiceRole) {
      const authClient = createClient(supabaseUrl, Deno.env.get('SUPABASE_ANON_KEY')!, {
        global: { headers: { Authorization: authHeader } },
      });
      const { data: { user }, error: authError } = await authClient.auth.getUser(token);
      if (authError || !user) return new Response(JSON.stringify({ success: false, error: 'Unauthorized' }), { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      const { data: roles } = await supabase.from('user_roles').select('role').eq('user_id', user.id);
      const roleNames = (roles ?? []).map((r: { role: string }) => r.role);
      if (!roleNames.some((role: string) => ['admin', 'owner', 'manager', 'dispatcher', 'staff'].includes(role))) {
        return new Response(JSON.stringify({ success: false, error: 'Forbidden' }), { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }
      isGlobalAdmin = roleNames.some((role: string) => ['admin', 'owner'].includes(role));
      if (!isGlobalAdmin) {
        const { data: profile } = await supabase.from('profiles').select('company_id').eq('auth_user_id', user.id).maybeSingle();
        callerCompanyId = profile?.company_id ?? null;
        if (!callerCompanyId) {
          const { data: profileById } = await supabase.from('profiles').select('company_id').eq('id', user.id).maybeSingle();
          callerCompanyId = profileById?.company_id ?? null;
        }
        if (!callerCompanyId) return new Response(JSON.stringify({ success: false, error: 'Company scope required' }), { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }
    }

    const body: NotificationRequest = await req.json();
    // الموعد واسم الفني يُرسلان للعميل: تُقبل صيغة تاريخ/وقت/اسم فقط، وغيرها يُحذف.
    Object.assign(body, cleanAppointmentFields(body));
    if (!isServiceRole) {
      // رسالة يطلبها مستخدم: موعد الزيارة يؤخذ من الموعد المحفوظ للطلب، لا مما يكتبه المرسل.
      Object.assign(body, await storedAppointmentFields(supabase, body.request_id));
    }
    console.log('📤 Processing maintenance notification', { request_id: body.request_id, event_type: body.event_type });

    const { 
      request_id, 
      event_type, 
      new_stage,
      scheduled_date,
      scheduled_time,
      send_sms = false,
    } = body;

    // Health check / system_check — return OK without querying DB
    if (event_type === 'system_check') {
      return new Response(
        JSON.stringify({ success: true, message: 'Notification service is healthy' }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Validate request
    if (typeof request_id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(request_id)) {
      return new Response(
        JSON.stringify({ success: false, error: 'Missing request_id' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Fetch request details
    let requestQuery = supabase
      .from('maintenance_requests')
      .select('*')
      .eq('id', request_id);
    if (!isServiceRole && !isGlobalAdmin) requestQuery = requestQuery.eq('company_id', callerCompanyId);
    const { data: request, error: fetchError } = await requestQuery.maybeSingle();

    if (fetchError || !request) {
      console.error('Request not found:', fetchError);
      return new Response(
        JSON.stringify({ success: false, error: 'Request not found' }),
        { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Fetch request lifecycle for timeline
    const { data: lifecycleData } = await supabase
      .from('request_lifecycle')
      .select('status, created_at')
      .eq('request_id', request_id)
      .order('created_at', { ascending: true });

    // Determine stage
    const stage = request.workflow_stage || 'submitted';
    
    // Check if this is a silent stage
    if (SILENT_STAGES.includes(stage)) {
      console.log(`📵 Stage ${stage} is silent, skipping notification`);
      return new Response(
        JSON.stringify({ success: true, message: 'Silent stage, no notification sent' }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Get notification status
    let notificationStatus = stageToNotificationStatus(stage);
    
    // Handle special event types
    if (event_type === 'request_created') {
      notificationStatus = 'received';
    } else if (event_type === 'technician_on_way') {
      notificationStatus = 'on_the_way';
    }

    if (!notificationStatus) {
      console.log(`📵 No notification template for stage: ${stage}`);
      return new Response(
        JSON.stringify({ success: true, message: 'No template for this stage' }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const template = NOTIFICATION_TEMPLATES[notificationStatus];
    if (!template) {
      return new Response(
        JSON.stringify({ success: false, error: 'Template not found' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Build variables
    const trackUrl = buildTrackUrl(request_id);
    const invoiceUrl = buildInvoiceUrl(request_id);
    const shortOrderId = request.request_number || request_id.substring(0, 8).toUpperCase();
    const customerName = request.client_name || 'عميلنا العزيز';

    // Resolve technician info if assigned
    let technicianName = body.technician_name || 'سيتم التعيين قريباً';
    let technicianPhone = '+1-555-728-5727';
    if (request.assigned_technician_id) {
      const { data: tech } = await supabase
        .from('technician_profiles')
        .select('full_name, phone')
        .eq('id', request.assigned_technician_id)
        .maybeSingle();
      if (tech) {
        technicianName = tech.full_name || technicianName;
        technicianPhone = tech.phone || technicianPhone;
      }
    }

    const cost = request.actual_cost || request.estimated_cost || 0;
    const createdDate = new Date(request.created_at).toLocaleDateString('ar-EG', {
      year: 'numeric', month: 'long', day: 'numeric'
    });

    const variables: Record<string, string> = {
      customer_name: customerName,
      order_id: shortOrderId,
      track_url: trackUrl,
      invoice_url: invoiceUrl,
      date: scheduled_date || '',
      time: scheduled_time || '',
      title: request.title || 'طلب صيانة',
      technician_name: technicianName,
      technician_phone: technicianPhone,
      cost: String(cost),
      created_date: createdDate,
      address: request.location || 'موقعك المسجل',
    };

    // Status labels for messages
    const statusLabels: Record<NotificationStatus, string> = {
      received: 'تم استلام طلب الصيانة',
      reviewed: 'تمت مراجعة الطلب',
      scheduled: 'تم تحديد الموعد',
      on_the_way: 'الفني في الطريق',
      in_progress: 'جاري التنفيذ',
      completed: 'تم الانتهاء',
      closed: 'تم الإغلاق',
    };

    const results: Array<{ channel: string; success: boolean; error?: string }> = [];

    // Send notifications based on template channels
    for (const channel of template.channels) {
      if (channel === 'email' && template.email && request.client_email) {
        const emailBody = replaceVariables(template.email.bodyTemplate, variables);
        const emailResult = await sendEmail(
          request.client_email,
          template.email.subject,
          customerName,
          shortOrderId,
          notificationStatus,
          statusLabels[notificationStatus],
          emailBody,
          template.email.buttonText,
          trackUrl,
          scheduled_date,
          scheduled_time,
          lifecycleData || []
        );
        results.push({ channel: 'email', ...emailResult });
      }

      if (channel === 'whatsapp' && template.whatsapp && request.client_phone) {
        const whatsappMessage = replaceVariables(template.whatsapp.template, variables);
        const templateMapping = buildTemplateForStatus(notificationStatus, {
          customer_name: customerName,
          order_id: shortOrderId,
          technician_name: body.technician_name,
          date: scheduled_date,
          time: scheduled_time,
          track_url: trackUrl,
          address: request.location || request.city || 'موقعك',
        });
        const whatsappResult = await sendWhatsApp(
          supabase,
          request.client_phone,
          whatsappMessage,
          request_id,
          notificationStatus,
          templateMapping
        );
        results.push({ channel: 'whatsapp', ...whatsappResult });

        // Send SMS as fallback if WhatsApp fails
        if (!whatsappResult.success && send_sms) {
          const smsResult = await sendSMS(
            supabase,
            request.client_phone,
            whatsappMessage,
            request_id
          );
          results.push({ channel: 'sms', ...smsResult });
        }
      }
    }

    // Also send in-app notification
    if (request.created_by) {
      await supabase.from('notifications').insert({
        recipient_id: request.created_by,
        title: statusLabels[notificationStatus],
        message: `طلب رقم ${shortOrderId}`,
        type: notificationStatus === 'completed' ? 'success' : 'info',
        entity_type: 'maintenance_request',
        entity_id: request_id,
        whatsapp_sent: results.some(r => r.channel === 'whatsapp' && r.success),
      });
      results.push({ channel: 'in_app', success: true });
    }

    // Notify staff for important events
    if (['received', 'completed', 'closed'].includes(notificationStatus)) {
      const { data: staffUsers } = await supabase
        .from('user_roles')
        .select('user_id')
        .in('role', ['admin', 'manager', 'dispatcher']);

      if (staffUsers && staffUsers.length > 0) {
        const staffNotifications = staffUsers
          .filter(u => u.user_id !== request.created_by)
          .map(u => ({
            recipient_id: u.user_id,
            title: `طلب جديد - ${shortOrderId}`,
            message: `${request.client_name || 'عميل'}: ${request.title}`,
            type: 'info',
            entity_type: 'maintenance_request',
            entity_id: request_id
          }));

        if (staffNotifications.length > 0) {
          await supabase.from('notifications').insert(staffNotifications);
        }
      }
    }

    // Sync status to JotForm if this request came from JotForm
    if (request.channel === 'jotform') {
      try {
        await supabase.functions.invoke('jotform-sync', {
          body: {
            request_id,
            status: request.status,
            workflow_stage: request.workflow_stage,
          }
        });
        results.push({ channel: 'jotform_sync', success: true });
      } catch (jotformErr) {
        console.warn('JotForm sync failed:', jotformErr);
        results.push({ channel: 'jotform_sync', success: false });
      }
    }

    console.log('✅ Notifications sent:', results);

    return new Response(
      JSON.stringify({ 
        success: true, 
        results,
        template: notificationStatus 
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );

  } catch (error: unknown) {
    console.error('❌ Notification handler error:', error);
    return new Response(
      JSON.stringify({ success: false, error: error instanceof Error ? error.message : String(error) }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
};

serve(handler);
