-- 1) First-time onboarding: never self-grant the technician role.
CREATE OR REPLACE FUNCTION public.complete_first_time_onboarding(p_requested_role app_role DEFAULT 'customer'::app_role, p_full_name text DEFAULT NULL::text, p_phone text DEFAULT NULL::text, p_avatar_url text DEFAULT NULL::text)
 RETURNS TABLE(roles app_role[], primary_role app_role, is_new_user boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_state record; v_role app_role; v_roles app_role[];
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Authentication required' USING errcode='28000'; END IF;
  PERFORM * FROM public.ensure_current_user_onboarding('customer', p_full_name, p_phone, p_avatar_url);
  SELECT * INTO v_state FROM public.get_my_onboarding_state();

  IF NOT v_state.needs_role_selection THEN
    RETURN QUERY SELECT v_state.roles, v_state.primary_role, false; RETURN;
  END IF;

  -- The technician role is granted only by management approval (approve_technician_profile).
  v_role := CASE WHEN p_requested_role = 'vendor' THEN 'vendor'::app_role ELSE 'customer'::app_role END;

  IF v_role <> 'customer' THEN
    INSERT INTO public.user_roles(user_id, role, assigned_at) VALUES (v_uid, v_role, now()) ON CONFLICT (user_id, role) DO NOTHING;
    DELETE FROM public.user_roles WHERE user_id = v_uid AND role = 'customer';
  END IF;

  PERFORM set_config('app.onboarding_bypass', '1', true);
  UPDATE public.profiles SET role = v_role::text, onboarding_completed_at = now(),
    name = COALESCE(NULLIF(trim(p_full_name),''), name),
    phone = COALESCE(NULLIF(trim(p_phone),''), phone),
    updated_at = now()
  WHERE auth_user_id = v_uid OR id = v_uid;
  PERFORM set_config('app.onboarding_bypass', '0', true);

  SELECT array_agg(ur.role) INTO v_roles FROM public.user_roles ur WHERE ur.user_id = v_uid;
  RETURN QUERY SELECT v_roles, v_role, true;
END; $function$;

-- 2) Request cost fields: only operational roles or the assigned technician may change them directly.
CREATE OR REPLACE FUNCTION public.fn_guard_request_cost_fields()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog'
AS $function$
BEGIN
  IF current_user IN ('authenticated', 'anon')
     AND (NEW.actual_cost IS DISTINCT FROM OLD.actual_cost OR NEW.estimated_cost IS DISTINCT FROM OLD.estimated_cost)
     AND NOT (
       public.has_role(auth.uid(), 'owner'::app_role) OR public.has_role(auth.uid(), 'admin'::app_role)
       OR public.has_role(auth.uid(), 'manager'::app_role) OR public.has_role(auth.uid(), 'staff'::app_role)
       OR public.has_role(auth.uid(), 'finance'::app_role) OR public.has_role(auth.uid(), 'accounting'::app_role)
       OR public.has_role(auth.uid(), 'dispatcher'::app_role)
       OR (OLD.assigned_technician_id IS NOT NULL
           AND OLD.assigned_technician_id = public.get_technician_id_for_user(auth.uid()))
     )
  THEN
    RAISE EXCEPTION 'cost_change_forbidden: only staff or the assigned technician may change request costs'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END; $function$;

DROP TRIGGER IF EXISTS trg_guard_request_cost_fields ON public.maintenance_requests;
CREATE TRIGGER trg_guard_request_cost_fields
  BEFORE UPDATE OF actual_cost, estimated_cost ON public.maintenance_requests
  FOR EACH ROW EXECUTE FUNCTION public.fn_guard_request_cost_fields();

-- 3) Invoices: only finance-capable roles may mark an invoice paid or unpaid.
CREATE OR REPLACE FUNCTION public.fn_guard_invoice_payment_state()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_changed boolean;
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN RETURN NEW; END IF;
  IF public.has_role(auth.uid(), 'owner'::app_role) OR public.has_role(auth.uid(), 'admin'::app_role)
     OR public.has_role(auth.uid(), 'manager'::app_role) OR public.has_role(auth.uid(), 'finance'::app_role)
     OR public.has_role(auth.uid(), 'accounting'::app_role) THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    v_changed := NEW.status = 'paid' OR NEW.paid_at IS NOT NULL;
  ELSE
    v_changed := (NEW.status IS DISTINCT FROM OLD.status AND (NEW.status = 'paid' OR OLD.status = 'paid'))
                 OR NEW.paid_at IS DISTINCT FROM OLD.paid_at;
  END IF;

  IF v_changed THEN
    RAISE EXCEPTION 'invoice_payment_state_forbidden: only finance roles may change the paid state of an invoice'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END; $function$;

DROP TRIGGER IF EXISTS trg_guard_invoice_payment_state ON public.invoices;
CREATE TRIGGER trg_guard_invoice_payment_state
  BEFORE INSERT OR UPDATE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.fn_guard_invoice_payment_state();

-- 4) Consultation bookings: visitor/customer-created bookings always start as pending.
CREATE OR REPLACE FUNCTION public.fn_force_booking_initial_status()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog'
AS $function$
BEGIN
  IF current_user IN ('authenticated', 'anon')
     AND NOT (public.has_role(auth.uid(), 'owner'::app_role) OR public.has_role(auth.uid(), 'admin'::app_role)
              OR public.has_role(auth.uid(), 'manager'::app_role))
  THEN
    NEW.status := 'pending';
  END IF;
  RETURN NEW;
END; $function$;

DROP TRIGGER IF EXISTS trg_force_booking_initial_status ON public.consultation_bookings;
CREATE TRIGGER trg_force_booking_initial_status
  BEFORE INSERT ON public.consultation_bookings
  FOR EACH ROW EXECUTE FUNCTION public.fn_force_booking_initial_status();