# Reviewer Instructions

## Current status

This document is a preparation aid, not proof of a completed review scenario. A complete end-to-end walkthrough cannot be recorded until the customer-consent intake is implemented and a real eligible Click-to-WhatsApp test conversation is available.

## Intended test walkthrough

1. Sign in to UberFix with an owner or administrator account.
2. Open `/admin/whatsapp-conversions`.
3. Enter the WhatsApp dataset ID and Test Events code from Meta Events Manager, then save them.
4. Confirm the chosen test dataset is separate from production campaigns. Test Events codes do not drop events from Meta's processing.
5. From an approved test Click-to-WhatsApp setup, send a message to the connected WhatsApp Business number.
6. Ask the customer to reply with a clear statement that explicitly agrees to share WhatsApp conversion-event data with Meta. A general “yes” or appointment confirmation must not grant consent. Confirm the system acknowledges the recorded choice.
7. Create or qualify the maintenance request in the same WhatsApp conversation and verify its event in the UberFix event list.
8. Send only after the owner has approved the test destination. Record the actual function response and verify the event in the intended test data source.

## Do not claim

- Do not claim that Meta permission is approved unless the Meta App Dashboard confirms it.
- Do not assume a `test_event_code` keeps an event out of Meta processing or production measurement.
- Do not present an event as production-delivered based on a Test Events response.
- Do not use customer data without a recorded consent event.