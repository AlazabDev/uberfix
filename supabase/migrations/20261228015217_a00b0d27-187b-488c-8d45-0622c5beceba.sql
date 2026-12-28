-- 1) صلاحية المالك تتطلب بريدًا مؤكدًا
CREATE OR REPLACE FUNCTION app_private.is_owner_email()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
  select exists(
    select 1 from public.authorized_owners ao
    join auth.users u on (
      (ao.is_pattern=false and lower(u.email)=lower(ao.email))
      or (ao.is_pattern=true and lower(u.email) like lower(ao.email_pattern))
    )
    where u.id=auth.uid() and ao.is_active=true
      and u.email_confirmed_at is not null
  )
$function$;

-- 2) سجل استخدام الذكاء الاصطناعي يكتبه الخادم فقط
DROP POLICY IF EXISTS ai_sessions_user_insert_own ON public.ai_sessions;
REVOKE INSERT ON public.ai_sessions FROM anon, authenticated;

-- 3) وقت إنشاء الحجز يضبطه الخادم للزوار والعملاء
CREATE OR REPLACE FUNCTION public.fn_force_booking_initial_status()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog'
AS $function$
BEGIN
  IF current_user = 'anon' THEN
    NEW.status := 'pending';
    NEW.created_at := now();
    NEW.updated_at := now();
  ELSIF current_user = 'authenticated' THEN
    IF NOT (public.has_role(auth.uid(), 'owner'::app_role) OR public.has_role(auth.uid(), 'admin'::app_role)
            OR public.has_role(auth.uid(), 'manager'::app_role)) THEN
      NEW.status := 'pending';
      NEW.created_at := now();
      NEW.updated_at := now();
    END IF;
  END IF;
  RETURN NEW;
END; $function$;

-- 4) سجل تسليم الإشعارات الخارجية: للمالك والإداري فقط (تبقى سياسة webhook_deliveries_admin_read)
DROP POLICY IF EXISTS "Admins read webhook deliveries" ON public.api_webhook_deliveries;

-- 5) العملاء: الملاحظات الخاصة ورقم واتساب غير مقروءين للحسابات المسجلة
REVOKE SELECT ON public.customers FROM anon, authenticated;
GRANT SELECT (id, customer_code, phone, name, email, is_active, first_seen_at, last_seen_at,
              created_at, updated_at, company_id, auth_user_id, address, current_location, metadata)
  ON public.customers TO authenticated;