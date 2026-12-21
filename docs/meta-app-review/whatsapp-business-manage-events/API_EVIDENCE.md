# API Evidence

## Current evidence

No request has been sent to Meta from this integration, so no HTTP response, `fbtrace_id`, or Events Manager result is available yet.

Meta's general Test Events documentation says `test_event_code` is for testing but those events are not dropped from event processing. The app therefore blocks outbound test requests until the owner chooses a destination that will not affect production campaigns: [Test Events documentation](https://developers.facebook.com/documentation/ads-commerce/conversions-api/using-the-api).

## Evidence to collect after setup

- Dataset ID and Test Events code source in Meta Events Manager (do not record access tokens).
- Timestamp and approved event name from the selected UberFix test event.
- Meta HTTP status, `events_received`, safe error text if rejected, and `fbtrace_id`.
- A screenshot of the event in Test Events, with customer identifiers and click identifiers redacted.
- Confirmation that the event remains marked as a test and that production delivery remains disabled.

The dashboard records response status and a Meta trace reference for test requests. Never attach raw access tokens, customer phone numbers, or conversation contents to this evidence.