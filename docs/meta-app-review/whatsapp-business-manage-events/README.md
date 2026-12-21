# UberFix WhatsApp Business Messaging Conversions

This package documents UberFix's implementation and review status for Meta's `whatsapp_business_manage_events` permission.

## Current implementation boundary

- WhatsApp Cloud API webhook referrals may provide a `ctwa_clid`; UberFix records that identifier with the WhatsApp Business Account, phone-number identifier, a one-way customer-phone digest, and the incoming message id.
- Eligible events are created only for maintenance requests marked as WhatsApp-originated, linked to a captured Click-to-WhatsApp attribution, and supported by the Business Messaging event list.
- The event queue has database idempotency and records payment purchases only after the payment transaction is `paid` with a `paid_at` timestamp.
- Customer consent is mandatory. Only a clear WhatsApp text explicitly agreeing to share conversion-event data with Meta is accepted; a generic yes is insufficient. Consent text itself is not copied into the conversion record.
- Production delivery remains disabled. Test-event delivery is paused until the owner selects an approved test destination because Meta says `test_event_code` events are not dropped from event processing.
- No production event has been sent and no successful Meta response is claimed by this document.

## Reviewer route

An authorized owner/admin can open `/admin/whatsapp-conversions` to configure the dataset and test event code and inspect events. External event delivery remains disabled pending the owner's destination choice.

## Review documents

- `PERMISSION_USAGE.md` — purpose and data handling.
- `REVIEWER_INSTRUCTIONS.md` — setup and test walkthrough, including current blockers.
- `VIDEO_SCRIPT.md` — proposed recording flow under five minutes.
- `TEST_RESULTS.md` — local, database, and external test status.
- `API_EVIDENCE.md` — evidence collection; currently no Meta response has been recorded.