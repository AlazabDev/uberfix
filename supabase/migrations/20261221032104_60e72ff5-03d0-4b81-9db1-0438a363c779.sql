CREATE TABLE public.whatsapp_conversion_config (
  id text PRIMARY KEY DEFAULT 'default',
  dataset_id text,
  test_event_code text,
  enabled boolean NOT NULL DEFAULT false,
  mode text NOT NULL DEFAULT 'disabled',
  production_approved boolean NOT NULL DEFAULT false,
  permission_verified boolean NOT NULL DEFAULT false,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON public.whatsapp_conversion_config FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.whatsapp_conversion_config TO service_role;
ALTER TABLE public.whatsapp_conversion_config ENABLE ROW LEVEL SECURITY;
CREATE POLICY whatsapp_conversion_config_service_only ON public.whatsapp_conversion_config FOR ALL TO service_role USING (true) WITH CHECK (true);
INSERT INTO public.whatsapp_conversion_config (id, mode, enabled) VALUES ('default', 'disabled', false) ON CONFLICT (id) DO NOTHING;

CREATE TABLE public.whatsapp_conversion_attributions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  waba_id text NOT NULL,
  phone_number_id text NOT NULL,
  contact_phone_hash text NOT NULL,
  ctwa_clid text NOT NULL,
  source_ad_id text,
  first_message_id text NOT NULL,
  request_id uuid REFERENCES public.maintenance_requests(id) ON DELETE SET NULL,
  consent_status text NOT NULL DEFAULT 'unknown',
  consent_at timestamptz,
  consent_message_id text,
  consent_evidence_hash text,
  captured_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT whatsapp_conversion_attributions_message_unique UNIQUE (first_message_id)
);
CREATE INDEX whatsapp_conversion_attributions_request_idx ON public.whatsapp_conversion_attributions (request_id, captured_at DESC);
CREATE INDEX whatsapp_conversion_attributions_phone_hash_idx ON public.whatsapp_conversion_attributions (contact_phone_hash, captured_at DESC);
REVOKE ALL ON public.whatsapp_conversion_attributions FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.whatsapp_conversion_attributions TO service_role;
ALTER TABLE public.whatsapp_conversion_attributions ENABLE ROW LEVEL SECURITY;
CREATE POLICY whatsapp_conversion_attributions_service_only ON public.whatsapp_conversion_attributions FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE TABLE public.whatsapp_conversion_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL DEFAULT gen_random_uuid(),
  event_name text NOT NULL,
  source_type text NOT NULL,
  source_id uuid NOT NULL,
  maintenance_request_id uuid REFERENCES public.maintenance_requests(id) ON DELETE SET NULL,
  attribution_id uuid REFERENCES public.whatsapp_conversion_attributions(id) ON DELETE SET NULL,
  event_time timestamptz NOT NULL,
  custom_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending',
  attempts smallint NOT NULL DEFAULT 0,
  response_code integer,
  response_reference text,
  error_message text,
  next_retry_at timestamptz,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT whatsapp_conversion_events_event_id_unique UNIQUE (event_id),
  CONSTRAINT whatsapp_conversion_events_source_unique UNIQUE (event_name, source_type, source_id)
);
CREATE INDEX whatsapp_conversion_events_status_created_idx ON public.whatsapp_conversion_events (status, created_at DESC);
CREATE INDEX whatsapp_conversion_events_request_idx ON public.whatsapp_conversion_events (maintenance_request_id, event_time DESC);
CREATE INDEX whatsapp_conversion_events_attribution_idx ON public.whatsapp_conversion_events (attribution_id, event_time DESC);
REVOKE ALL ON public.whatsapp_conversion_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.whatsapp_conversion_events TO service_role;
ALTER TABLE public.whatsapp_conversion_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY whatsapp_conversion_events_service_only ON public.whatsapp_conversion_events FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE OR REPLACE FUNCTION public.fn_enqueue_whatsapp_conversion_event(
  p_event_name text,
  p_source_type text,
  p_source_id uuid,
  p_request_id uuid,
  p_event_time timestamptz,
  p_custom_data jsonb DEFAULT '{}'::jsonb
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_request_channel text;
  v_attribution public.whatsapp_conversion_attributions%ROWTYPE;
  v_status text := 'skipped';
  v_reason text := 'attribution_missing';
  v_event_id uuid;
BEGIN
  IF p_event_name NOT IN ('LeadSubmitted','QualifiedLead','OrderCreated','Purchase','OrderDelivered','OrderCanceled','RatingProvided')
     OR p_source_id IS NULL OR p_request_id IS NULL OR p_event_time IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT lower(coalesce(channel, '')) INTO v_request_channel
  FROM public.maintenance_requests
  WHERE id = p_request_id;
  IF v_request_channel IS DISTINCT FROM 'whatsapp' THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_attribution
  FROM public.whatsapp_conversion_attributions
  WHERE request_id = p_request_id
  ORDER BY captured_at DESC
  LIMIT 1;

  IF FOUND THEN
    IF v_attribution.consent_status <> 'granted' OR v_attribution.consent_at IS NULL THEN
      v_reason := 'customer_consent_required';
    ELSIF v_attribution.expires_at <= now() OR p_event_time < now() - interval '7 days' THEN
      v_reason := 'attribution_window_expired';
    ELSE
      v_status := 'pending';
      v_reason := NULL;
    END IF;
  END IF;

  INSERT INTO public.whatsapp_conversion_events (
    event_name, source_type, source_id, maintenance_request_id, attribution_id,
    event_time, custom_data, status, error_message
  ) VALUES (
    p_event_name, p_source_type, p_source_id, p_request_id,
    CASE WHEN FOUND THEN v_attribution.id ELSE NULL END,
    p_event_time, coalesce(p_custom_data, '{}'::jsonb), v_status, v_reason
  )
  ON CONFLICT (event_name, source_type, source_id) DO NOTHING
  RETURNING id INTO v_event_id;

  IF v_event_id IS NULL THEN
    SELECT id INTO v_event_id
    FROM public.whatsapp_conversion_events
    WHERE event_name = p_event_name AND source_type = p_source_type AND source_id = p_source_id;
  END IF;
  RETURN v_event_id;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_enqueue_whatsapp_conversion_event(text, text, uuid, uuid, timestamptz, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_enqueue_whatsapp_conversion_event(text, text, uuid, uuid, timestamptz, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_capture_whatsapp_request_conversion()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF lower(coalesce(NEW.channel, '')) <> 'whatsapp' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    PERFORM public.fn_enqueue_whatsapp_conversion_event('LeadSubmitted', 'request', NEW.id, NEW.id, NEW.created_at, '{}'::jsonb);
    RETURN NEW;
  END IF;

  IF OLD.workflow_stage_v2 IS DISTINCT FROM NEW.workflow_stage_v2 THEN
    CASE NEW.workflow_stage_v2::text
      WHEN 'triaged' THEN
        PERFORM public.fn_enqueue_whatsapp_conversion_event('QualifiedLead', 'request', NEW.id, NEW.id, NEW.updated_at, '{}'::jsonb);
      WHEN 'scheduled' THEN
        PERFORM public.fn_enqueue_whatsapp_conversion_event('OrderCreated', 'request', NEW.id, NEW.id, NEW.updated_at, '{}'::jsonb);
      WHEN 'completed' THEN
        PERFORM public.fn_enqueue_whatsapp_conversion_event('OrderDelivered', 'request', NEW.id, NEW.id, NEW.updated_at, '{}'::jsonb);
      WHEN 'cancelled' THEN
        PERFORM public.fn_enqueue_whatsapp_conversion_event('OrderCanceled', 'request', NEW.id, NEW.id, NEW.updated_at, '{}'::jsonb);
      ELSE
        NULL;
    END CASE;
  END IF;

  IF OLD.rating IS DISTINCT FROM NEW.rating AND NEW.rating BETWEEN 1 AND 5 THEN
    PERFORM public.fn_enqueue_whatsapp_conversion_event('RatingProvided', 'request', NEW.id, NEW.id, NEW.updated_at, jsonb_build_object('rating', NEW.rating));
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_capture_whatsapp_request_conversion() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER trg_capture_whatsapp_request_conversion
AFTER INSERT OR UPDATE OF workflow_stage_v2, rating ON public.maintenance_requests
FOR EACH ROW EXECUTE FUNCTION public.fn_capture_whatsapp_request_conversion();

CREATE OR REPLACE FUNCTION public.fn_capture_whatsapp_payment_conversion()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF lower(coalesce(NEW.status, '')) = 'paid' AND NEW.paid_at IS NOT NULL AND NEW.request_id IS NOT NULL THEN
    PERFORM public.fn_enqueue_whatsapp_conversion_event(
      'Purchase', 'payment', NEW.id, NEW.request_id, NEW.paid_at,
      jsonb_build_object('value', NEW.amount, 'currency', NEW.currency)
    );
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_capture_whatsapp_payment_conversion() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER trg_capture_whatsapp_payment_conversion
AFTER INSERT OR UPDATE OF status, paid_at ON public.payment_transactions
FOR EACH ROW EXECUTE FUNCTION public.fn_capture_whatsapp_payment_conversion();

CREATE OR REPLACE FUNCTION public.fn_capture_whatsapp_review_conversion()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.request_id IS NOT NULL AND NEW.rating BETWEEN 1 AND 5 THEN
    PERFORM public.fn_enqueue_whatsapp_conversion_event(
      'RatingProvided', 'review', NEW.id, NEW.request_id, NEW.created_at,
      jsonb_build_object('rating', NEW.rating)
    );
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_capture_whatsapp_review_conversion() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER trg_capture_whatsapp_review_conversion
AFTER INSERT ON public.reviews
FOR EACH ROW EXECUTE FUNCTION public.fn_capture_whatsapp_review_conversion();

CREATE OR REPLACE FUNCTION public.fn_refresh_whatsapp_conversion_consent()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_request_created_at timestamptz;
BEGIN
  IF NEW.request_id IS NULL THEN
    RETURN NEW;
  END IF;

  UPDATE public.whatsapp_conversion_events
  SET attribution_id = NEW.id,
      status = CASE
        WHEN NEW.consent_status = 'granted' AND NEW.consent_at IS NOT NULL
          AND NEW.expires_at > now() AND event_time >= now() - interval '7 days' THEN 'pending'
        ELSE 'skipped'
      END,
      error_message = CASE
        WHEN NEW.consent_status = 'granted' AND NEW.consent_at IS NOT NULL
          AND NEW.expires_at > now() AND event_time >= now() - interval '7 days' THEN NULL
        WHEN NEW.consent_status <> 'granted' OR NEW.consent_at IS NULL THEN 'customer_consent_required'
        ELSE 'attribution_window_expired'
      END,
      next_retry_at = NULL,
      updated_at = now()
  WHERE maintenance_request_id = NEW.request_id
    AND status IN ('pending','failed','skipped');

  SELECT created_at INTO v_request_created_at
  FROM public.maintenance_requests WHERE id = NEW.request_id;
  IF FOUND THEN
    PERFORM public.fn_enqueue_whatsapp_conversion_event(
      'LeadSubmitted', 'request', NEW.request_id, NEW.request_id, v_request_created_at, '{}'::jsonb
    );
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_refresh_whatsapp_conversion_consent() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER trg_refresh_whatsapp_conversion_consent
AFTER INSERT OR UPDATE OF request_id, consent_status, consent_at, expires_at ON public.whatsapp_conversion_attributions
FOR EACH ROW EXECUTE FUNCTION public.fn_refresh_whatsapp_conversion_consent();