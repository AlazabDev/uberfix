import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

interface ExtractionRequest {
  fileBase64?: string;
  mimeType?: string;
  textContent?: string; // في حال رفع ملف Excel أو CSV محول لنص

}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
const MAX_BODY_BYTES = 14 * 1024 * 1024;
const MAX_TEXT_LENGTH = 500_000;
const supportedMimes = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp"]);

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const authorization = req.headers.get("Authorization");
    if (!authorization?.startsWith("Bearer ")) return json({ error: "Unauthorized" }, 401);
    const url = Deno.env.get("SUPABASE_URL");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    if (!url || !anonKey) return json({ error: "Service unavailable" }, 503);
    const caller = createClient(url, anonKey, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false, autoRefreshToken: false } });
    const { data: { user }, error: authError } = await caller.auth.getUser(authorization.slice(7));
    if (authError || !user) return json({ error: "Unauthorized" }, 401);
    const { data: allowed, error: roleError } = await caller.rpc("has_any_role", { p_roles: ["owner", "admin"] });
    if (roleError || allowed !== true) return json({ error: "Forbidden" }, 403);

    if (Number(req.headers.get("content-length") || 0) > MAX_BODY_BYTES) return json({ error: "File too large" }, 413);
    const reader = req.body?.getReader();
    if (!reader) return json({ error: "No content provided" }, 400);
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) { await reader.cancel(); return json({ error: "File too large" }, 413); }
      chunks.push(value);
    }
    const body = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
    let input: ExtractionRequest;
    try { input = JSON.parse(new TextDecoder().decode(body)); } catch { return json({ error: "Invalid JSON" }, 400); }
    if (!input || typeof input !== "object") return json({ error: "Invalid input" }, 400);
    const { fileBase64, mimeType, textContent } = input;
    if (fileBase64 !== undefined && (typeof fileBase64 !== "string" || typeof mimeType !== "string" || !supportedMimes.has(mimeType) || !/^[A-Za-z0-9+/]+={0,2}$/.test(fileBase64))) return json({ error: "Unsupported file" }, 400);
    if (textContent !== undefined && (typeof textContent !== "string" || textContent.length > MAX_TEXT_LENGTH)) return json({ error: "Invalid or oversized text" }, 400);
    if (Boolean(fileBase64) === Boolean(textContent)) return json({ error: "Provide exactly one document" }, 400);
    const apiKey = Deno.env.get("GEMINI_API_KEY");
    const model = Deno.env.get("GEMINI_MODEL") || "gemini-2.5-flash";
    if (!/^[a-zA-Z0-9._-]+$/.test(model)) return json({ error: "Invalid model configuration" }, 503);

    if (!apiKey) {
      return new Response(JSON.stringify({ error: "Missing AI API Key" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const systemPrompt = `أنت مساعد خبير في استخراج وتحليل بيانات أذون الصيانة الفنية والتاريخية.
المهمة: استخراج قائمة طلبات الصيانة من المستند المرفق (PDF، صورة، أو جدول).
يجب إرجاع النتيجة حصراً بصيغة JSON Array بدون أي كود ماركداون خارجي، وكل عنصر يحتوي على الحقول التالية:
- title: عنوان مختصر للعملية (مثال: صيانة تكييف، إصلاح تسريب مياه).
- description: وصف ما تم إنجازه وقطع الغيار إن وجدت.
- client_name: اسم العميل أو المستأجر.
- client_phone: رقم الهاتف بصيغة دولية أو محلية إن وجد.
- location: العنوان أو اسم العقار والوحدة.
- service_type: التصنيف (hvac, plumbing, electrical, carpentry, general).
- total_cost: التكلفة الإجمالية أو السعر إن وجد (رقم فقط).
- completed_at: تاريخ انتهاء الصيانة بصيغة YYYY-MM-DD.
- technician_notes: أي ملاحظات فنية إضافية.
إذا كان الحقل غير واضح أو ناقص، اتركه null لتمكين المراجعة البشرية.`;

    // إعداد الحمولة لنموذج Gemini
    const contents: any[] = [];
    if (fileBase64 && mimeType) {
      contents.push({
        role: "user",
        parts: [
          { text: systemPrompt },
          { inline_data: { mime_type: mimeType, data: fileBase64 } },
        ],
      });
    } else if (textContent) {
      contents.push({
        role: "user",
        parts: [{ text: `${systemPrompt}\n\nنص المستند:\n${textContent}` }],
      });
    } else {
      return new Response(JSON.stringify({ error: "No content provided" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({ contents, generationConfig: { responseMimeType: "application/json" } }),
        signal: AbortSignal.timeout(90_000),
      }
    );

    if (!response.ok) return json({ error: "Extraction provider failed" }, 502);
    const result = await response.json();
    const rawText = result.candidates?.[0]?.content?.parts?.[0]?.text || "[]";
    const cleanedJson = rawText.replace(/```json/g, "").replace(/```/g, "").trim();
    const extractedData: unknown = JSON.parse(cleanedJson);
    if (!Array.isArray(extractedData) || extractedData.length > 500 || extractedData.some(item => !item || typeof item !== "object" || Array.isArray(item))) return json({ error: "Invalid extraction result" }, 502);

    return new Response(JSON.stringify({ success: true, items: extractedData }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch {
    return json({ error: "Document extraction failed" }, 500);
  }
});
