ALTER POLICY projects_authenticated_read ON public.projects TO authenticated
USING (
  (SELECT public.has_any_role(ARRAY['owner','admin','manager','finance']::public.app_role[]))
  OR manager_id = (SELECT auth.uid()::text)
);
-- Keep public projection under the caller's RLS. No financial field exposure.
ALTER VIEW public.v_projects_public SET (security_invoker = true);
REVOKE EXECUTE ON FUNCTION public.fn_agent_timers_sync_dispatcher() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fn_appointment_agent_timers() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fn_block_maintenance_request_delete() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fn_cancel_agent_timers(uuid,text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fn_claim_due_agent_timers(integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fn_receipt_voucher_sync_totals() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fn_request_stage_agent_timers() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fn_schedule_agent_timers(uuid,uuid,timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fn_settle_agent_timer(uuid,text,text,text,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_agent_timers_sync_dispatcher(), public.fn_cancel_agent_timers(uuid,text), public.fn_claim_due_agent_timers(integer), public.fn_schedule_agent_timers(uuid,uuid,timestamptz), public.fn_settle_agent_timer(uuid,text,text,text,integer) TO service_role;
