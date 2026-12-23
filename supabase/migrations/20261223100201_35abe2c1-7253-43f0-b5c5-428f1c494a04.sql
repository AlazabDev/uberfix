CREATE OR REPLACE FUNCTION public.fn_force_booking_initial_status()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog'
AS $function$
BEGIN
  IF current_user = 'anon' THEN
    NEW.status := 'pending';
  ELSIF current_user = 'authenticated' THEN
    IF NOT (public.has_role(auth.uid(), 'owner'::app_role) OR public.has_role(auth.uid(), 'admin'::app_role)
            OR public.has_role(auth.uid(), 'manager'::app_role)) THEN
      NEW.status := 'pending';
    END IF;
  END IF;
  RETURN NEW;
END; $function$;

CREATE OR REPLACE FUNCTION public.fn_guard_invoice_payment_state()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_changed boolean;
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN RETURN NEW; END IF;
  IF current_user = 'authenticated' THEN
    IF public.has_role(auth.uid(), 'owner'::app_role) OR public.has_role(auth.uid(), 'admin'::app_role)
       OR public.has_role(auth.uid(), 'manager'::app_role) OR public.has_role(auth.uid(), 'finance'::app_role)
       OR public.has_role(auth.uid(), 'accounting'::app_role) THEN
      RETURN NEW;
    END IF;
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

CREATE OR REPLACE FUNCTION public.fn_guard_request_cost_fields()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog'
AS $function$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN RETURN NEW; END IF;
  IF NEW.actual_cost IS NOT DISTINCT FROM OLD.actual_cost
     AND NEW.estimated_cost IS NOT DISTINCT FROM OLD.estimated_cost THEN
    RETURN NEW;
  END IF;
  IF current_user = 'authenticated' THEN
    IF public.has_role(auth.uid(), 'owner'::app_role) OR public.has_role(auth.uid(), 'admin'::app_role)
       OR public.has_role(auth.uid(), 'manager'::app_role) OR public.has_role(auth.uid(), 'staff'::app_role)
       OR public.has_role(auth.uid(), 'finance'::app_role) OR public.has_role(auth.uid(), 'accounting'::app_role)
       OR public.has_role(auth.uid(), 'dispatcher'::app_role) THEN
      RETURN NEW;
    END IF;
    IF OLD.assigned_technician_id IS NOT NULL
       AND OLD.assigned_technician_id = public.get_technician_id_for_user(auth.uid()) THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'cost_change_forbidden: only staff or the assigned technician may change request costs'
    USING ERRCODE = '42501';
END; $function$;