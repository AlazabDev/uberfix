# تغييرات Supabase المجهزة — غير مطبقة

لا تُنفذ هذه التعليمات على Supabase المشتركة. رفض المالك ذلك صراحة في 25 ديسمبر 2026.
تُقدم هذه التعريفات لاحقًا عبر أداة الترحيلات فقط، بعد موافقة منفصلة وفي بيئة اختبار أولًا.
لا ينتمي هذا الملف إلى سجل الترحيلات، ولا يغيّر قاعدة البيانات.

## التصميم

- استقبال محفوظ لكل إرسال صحيح، قبل محاولة مطابقة الشركة/الفرع/العقار.
- لا يستطيع الزائر قراءة سجل الاستقبال أو معرفة نتيجة المطابقة. يستطيع المالك والإداري مراجعة كل الاستقبالات؛ المدير والموظف يقرآن ما تم ربطه بشركتهما فقط.
- العرض المقنّع يحافظ على صلاحيات القراءة الحالية: المالك والإداري والمدير والموظف. لا يقرأ ولا يعرض المحتوى الأصلي أو عنوان الشبكة أو وكيل المتصفح.
- عداد استخدام مشترك ذري في PostgreSQL، قابل لإعادة استخدام المفتاح بعد انتهاء نافذته؛ لا يوجد رجوع إلى ذاكرة نسخة الخدمة عند الفشل.
- الحدود المجهزة كقيم أولية: 100 إرسال عام في الدقيقة إجمالًا، 5 لكل متصل؛ 30 لكل مستهلك API؛ 60 بداية جلسة صوت في الدقيقة إجمالًا و3 بدايات لكل مستخدم في الساعة. هذه قيم مقترحة وليست أرقامًا اختارها المالك.
- عنوان الشبكة ليس هوية مثبتة. الحد الإجمالي يظل قائمًا حتى مع تغيير عنوان المتصل أو تزوير ترويساته؛ يجب ضبط سلسلة البروكسي الموثوقة في بيئة الاستضافة.
- يلزم تنظيف العدادات المنتهية منذ أكثر من يوم. دالة التنظيف أدناه مُجهزة دون جدولة؛ تشغيلها كل ساعة يعني 24 تشغيلًا في اليوم، ولم يُفعّل هنا أي تشغيل.

## SQL المجهز

```sql
BEGIN;

CREATE SEQUENCE public.public_intake_receipt_seq;
CREATE TABLE public.public_request_intakes (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 receipt_code text NOT NULL UNIQUE DEFAULT
  ('UF/IN/' || to_char(now(), 'YYMMDD') || '/' || lpad(nextval('public.public_intake_receipt_seq')::text, 9, '0')),
 payload jsonb NOT NULL,
 status text NOT NULL DEFAULT 'needs_review',
 request_id uuid REFERENCES public.maintenance_requests(id) ON DELETE SET NULL,
 company_id uuid REFERENCES public.companies(id) ON DELETE SET NULL,
 branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.public_request_intakes TO authenticated;
GRANT ALL ON public.public_request_intakes TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.public_intake_receipt_seq TO service_role;
ALTER TABLE public.public_request_intakes ENABLE ROW LEVEL SECURITY;
CREATE POLICY public_intakes_authorized_read ON public.public_request_intakes
 FOR SELECT TO authenticated USING (
  public.has_role(auth.uid(), 'owner'::public.app_role)
  OR public.has_role(auth.uid(), 'admin'::public.app_role)
  OR (company_id = public.get_current_user_company_id() AND (
   public.has_role(auth.uid(), 'manager'::public.app_role)
   OR public.has_role(auth.uid(), 'staff'::public.app_role)))
 );
CREATE INDEX public_intakes_status_date ON public.public_request_intakes(status, created_at DESC);
CREATE INDEX public_intakes_date ON public.public_request_intakes(created_at DESC);
CREATE INDEX public_intakes_company_date ON public.public_request_intakes(company_id, created_at DESC);
CREATE INDEX public_intakes_branch ON public.public_request_intakes(branch_id);
CREATE INDEX public_intakes_request ON public.public_request_intakes(request_id);
CREATE FUNCTION public.validate_public_intake() RETURNS trigger LANGUAGE plpgsql
 SET search_path = public, pg_catalog AS $$
BEGIN
 IF NEW.status NOT IN ('needs_review','routed') OR jsonb_typeof(NEW.payload) <> 'object' THEN
  RAISE EXCEPTION 'invalid_public_intake';
 END IF;
 IF NEW.status = 'routed' AND (NEW.request_id IS NULL OR NEW.company_id IS NULL OR NEW.branch_id IS NULL) THEN
  RAISE EXCEPTION 'routed_intake_requires_request_scope';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.validate_public_intake() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_public_intake() TO service_role;
CREATE TRIGGER validate_public_intake_before_write BEFORE INSERT OR UPDATE ON public.public_request_intakes
 FOR EACH ROW EXECUTE FUNCTION public.validate_public_intake();
CREATE TRIGGER public_intakes_touch_updated_at BEFORE UPDATE ON public.public_request_intakes
 FOR EACH ROW EXECUTE FUNCTION public.fn_touch_updated_at();

CREATE TABLE public.gateway_usage_buckets (
 key text PRIMARY KEY,
 hits integer NOT NULL,
 expires_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT ALL ON public.gateway_usage_buckets TO service_role;
ALTER TABLE public.gateway_usage_buckets ENABLE ROW LEVEL SECURITY;
-- No user policies: only server service_role can reach these counters.
CREATE INDEX gateway_usage_expiry ON public.gateway_usage_buckets(expires_at);
CREATE TRIGGER gateway_usage_touch_updated_at BEFORE UPDATE ON public.gateway_usage_buckets
 FOR EACH ROW EXECUTE FUNCTION public.fn_touch_updated_at();
CREATE FUNCTION public.consume_gateway_usage(p_key text, p_limit integer, p_window_seconds integer)
 RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_catalog AS $$
DECLARE v_hits integer; v_expiry timestamptz; v_now timestamptz := clock_timestamp();
BEGIN
 IF p_key IS NULL OR p_key !~ '^[a-f0-9]{64}$' OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 10000
  OR p_window_seconds IS NULL OR p_window_seconds NOT BETWEEN 1 AND 86400 THEN
  RAISE EXCEPTION 'invalid_usage_parameters';
 END IF;
 INSERT INTO public.gateway_usage_buckets(key, hits, expires_at)
 VALUES(p_key, 1, v_now + make_interval(secs => p_window_seconds))
 ON CONFLICT(key) DO UPDATE SET
  hits = CASE WHEN gateway_usage_buckets.expires_at <= v_now THEN 1
              ELSE LEAST(gateway_usage_buckets.hits + 1, p_limit + 1) END,
  expires_at = CASE WHEN gateway_usage_buckets.expires_at <= v_now
                   THEN v_now + make_interval(secs => p_window_seconds)
                   ELSE gateway_usage_buckets.expires_at END,
  updated_at = v_now
 RETURNING hits, expires_at INTO v_hits, v_expiry;
 RETURN jsonb_build_object('allowed', v_hits <= p_limit,
  'retry_after', GREATEST(1, ceil(extract(epoch FROM (v_expiry - v_now)))::integer));
END $$;
REVOKE ALL ON FUNCTION public.consume_gateway_usage(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_gateway_usage(text, integer, integer) TO service_role;
CREATE FUNCTION public.cleanup_gateway_usage() RETURNS void
 LANGUAGE sql SECURITY INVOKER SET search_path = public, pg_catalog AS $$
 DELETE FROM public.gateway_usage_buckets WHERE expires_at < now() - interval '1 day';
$$;
REVOKE ALL ON FUNCTION public.cleanup_gateway_usage() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_gateway_usage() TO service_role;

-- This owner-executed projection has an explicit caller role predicate.
-- No original body/header/IP/user-agent column is needed by the projection.
CREATE OR REPLACE VIEW public.api_gateway_logs_masked WITH (security_invoker = false, security_barrier = true) AS
SELECT id, request_id, method, route, status_code, duration_ms, response_size,
 consumer_id, consumer_type, created_at,
 '[REDACTED]'::text AS client_ip_masked,
 '[REDACTED]'::text AS request_body_safe,
 '[REDACTED]'::text AS user_agent
FROM public.api_gateway_logs
WHERE auth.uid() IS NOT NULL AND (
 public.has_role(auth.uid(), 'owner'::public.app_role)
 OR public.has_role(auth.uid(), 'admin'::public.app_role)
 OR public.has_role(auth.uid(), 'manager'::public.app_role)
 OR public.has_role(auth.uid(), 'staff'::public.app_role)
);
REVOKE ALL ON public.api_gateway_logs_masked FROM PUBLIC, anon;
GRANT SELECT ON public.api_gateway_logs_masked TO authenticated, service_role;
COMMIT;
```

## اختبارات البيانات المطلوبة قبل السماح بالتطبيق

1. نفّذ SQL في قاعدة اختبار منفصلة وتأكد من منح كل جدول جديد صلاحياته في الترحيل نفسه.
2. بحساب عميل وزائر: لا قراءة للاستقبال أو العدادات أو السجل، ولا تنفيذ لدالة الحد.
3. بحساب إداري ومالك: عرض الاستقبال غير المطابق والسجل المقنّع؛ بموظف ومدير: استقبال الشركة المرتبط فقط.
4. لا يستطيع authenticated قراءة الأعمدة الأصلية المسحوبة الصلاحية؛ لا تغيير لمنحها الحالية.
5. أرسل عشرة استدعاءات متوازية لدالة الحد بالمفتاح نفسه وحدّ 5: خمسة مسموحة وخمسة مرفوضة، ثم تحقق من إعادة الاستخدام بعد نافذتها.
6. تحقق من أن تحديث الاستقبال إلى routed لا ينجح دون الربط بالطلب والشركة والفرع.
7. اختبر فشل الربط بعد نجاح البوابة: يُسترجع الطلب بالمسار الحالي المانع للتكرار، ولا تعاد محاولة إنشاء طلب مختلف.
8. تجهيز مراجعة الطلب غير المطابق لا يعني تعيين شركة افتراضية: يراجع المسؤول الإدخال أولًا، ثم يُنشئ عبر البوابة الحالية.

لم تُنفذ هذه الاختبارات على Supabase المشتركة، ولم تُفعّل حماية كلمات المرور أو تُعدل إعدادات المستهلكين.
