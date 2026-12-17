CREATE OR REPLACE FUNCTION public.public_submit_rating(query_text text, rating_value integer, comment_text text DEFAULT NULL::text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_request public.maintenance_requests%ROWTYPE;
  v_allowed_stages text[] := ARRAY['completed','billed','paid','handover_to_admin','closed'];
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'request_not_found');
  END IF;
  IF rating_value IS NULL OR rating_value < 1 OR rating_value > 5 THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid_rating');
  END IF;
  SELECT * INTO v_request
  FROM public.maintenance_requests mr
  WHERE (mr.id::text = trim(query_text) OR mr.request_number = trim(query_text))
    AND public.current_user_owns_request(mr.id)
  LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'request_not_found');
  END IF;
  IF v_request.workflow_stage_v2::text <> ALL(v_allowed_stages) THEN
    RETURN jsonb_build_object('success', false, 'error', 'request_not_completed');
  END IF;
  IF v_request.rating IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'already_rated');
  END IF;
  UPDATE public.maintenance_requests
  SET rating = rating_value,
      feedback_comment = NULLIF(trim(coalesce(comment_text,'')), ''),
      rated_at = now()
  WHERE id = v_request.id AND rating IS NULL
    AND public.current_user_owns_request(id);
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'request_not_found');
  END IF;
  RETURN jsonb_build_object('success', true, 'rating', rating_value);
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.public_submit_rating(text,integer,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.public_submit_rating(text,integer,text) TO authenticated;
