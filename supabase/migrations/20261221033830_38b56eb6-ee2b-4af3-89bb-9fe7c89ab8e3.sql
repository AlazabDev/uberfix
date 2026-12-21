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
  v_event_source_type text := p_source_type;
  v_event_source_id uuid := p_source_id;
  v_has_attribution boolean := false;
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

  -- A rating may be recorded both on the request and in reviews; use the request as its canonical source.
  IF p_event_name = 'RatingProvided' THEN
    v_event_source_type := 'request';
    v_event_source_id := p_request_id;
  END IF;

  SELECT * INTO v_attribution
  FROM public.whatsapp_conversion_attributions
  WHERE request_id = p_request_id
  ORDER BY captured_at DESC
  LIMIT 1;
  v_has_attribution := FOUND;

  IF v_has_attribution THEN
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
    p_event_name, v_event_source_type, v_event_source_id, p_request_id,
    CASE WHEN v_has_attribution THEN v_attribution.id ELSE NULL END,
    p_event_time, coalesce(p_custom_data, '{}'::jsonb), v_status, v_reason
  )
  ON CONFLICT (event_name, source_type, source_id) DO NOTHING
  RETURNING id INTO v_event_id;

  IF v_event_id IS NULL THEN
    SELECT id INTO v_event_id
    FROM public.whatsapp_conversion_events
    WHERE event_name = p_event_name
      AND source_type = v_event_source_type
      AND source_id = v_event_source_id;
  END IF;
  RETURN v_event_id;
END;
$$;