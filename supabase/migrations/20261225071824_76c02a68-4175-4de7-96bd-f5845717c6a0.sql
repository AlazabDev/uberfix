-- Fail fast if a management function would lose access to the columns hidden below.
DO $$
DECLARE v_names text;
BEGIN
  SELECT string_agg(p.proname, ', ') INTO v_names
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname IN ('fn_create_webhook_subscription','fn_toggle_webhook_subscription','fn_delete_webhook_subscription',
                      'fn_create_api_consumer','fn_update_api_consumer','fn_update_api_consumer_extended',
                      'fn_toggle_api_consumer','fn_revoke_api_consumer','fn_rotate_api_consumer','fn_issue_client_secret')
    AND NOT p.prosecdef;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'Functions are not SECURITY DEFINER and would break: %', v_names;
  END IF;
END $$;

-- 1) Stores: regular staff no longer read soft-deleted stores.
DROP POLICY IF EXISTS stores_staff_read ON public.stores;
CREATE POLICY stores_staff_read ON public.stores
FOR SELECT TO authenticated
USING (
  has_role(auth.uid(), 'owner'::app_role)
  OR has_role(auth.uid(), 'admin'::app_role)
  OR has_role(auth.uid(), 'manager'::app_role)
  OR (has_role(auth.uid(), 'staff'::app_role) AND COALESCE(is_deleted, false) = false)
);

-- 2) Branches: company members read active branches only; managers keep full access through branches_staff_manage.
DROP POLICY IF EXISTS branches_company_read ON public.branches;
CREATE POLICY branches_company_read ON public.branches
FOR SELECT TO authenticated
USING (company_id = get_current_user_company_id() AND is_active);

-- 3) Integration consumers: a safe flag replaces reading the secret hash.
ALTER TABLE public.api_consumers
  ADD COLUMN IF NOT EXISTS has_client_secret boolean GENERATED ALWAYS AS (client_secret_hash IS NOT NULL) STORED;

-- 4) Hide credential and raw-payload columns from signed-in roles (service role keeps full access).
DO $$
DECLARE
  v_cols text;
  v_rule record;
BEGIN
  FOR v_rule IN
    SELECT * FROM (VALUES
      ('api_consumers', ARRAY['api_key','api_key_hash','client_secret_hash','webhook_secret']),
      ('api_webhook_subscriptions', ARRAY['secret']),
      ('api_gateway_logs', ARRAY['request_body','request_headers','response_headers'])
    ) AS t(tbl, hidden)
  LOOP
    SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position) INTO v_cols
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = v_rule.tbl
      AND NOT (column_name = ANY (v_rule.hidden));
    EXECUTE format('REVOKE SELECT ON public.%I FROM anon, authenticated', v_rule.tbl);
    EXECUTE format('GRANT SELECT (%s) ON public.%I TO authenticated', v_cols, v_rule.tbl);
  END LOOP;
END $$;

-- 5) Property QR codes: a version that revokes earlier codes when raised.
ALTER TABLE public.properties
  ADD COLUMN IF NOT EXISTS qr_token_version integer NOT NULL DEFAULT 1;

CREATE OR REPLACE FUNCTION public.fn_guard_property_qr_version()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.qr_token_version < OLD.qr_token_version THEN
    RAISE EXCEPTION 'qr_token_version can only increase';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_property_qr_version ON public.properties;
CREATE TRIGGER trg_guard_property_qr_version
BEFORE UPDATE OF qr_token_version ON public.properties
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_property_qr_version();