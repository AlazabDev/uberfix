# Reviewer Instructions

## Current status

This document is a preparation aid, not proof of a completed review scenario. A complete end-to-end walkthrough cannot be recorded until the customer-consent intake is implemented and a real eligible Click-to-WhatsApp test conversation is available.

## Intended test walkthrough

1. Sign in to UberFix with an owner or administrator account.
2. Open `/admin/whatsapp-conversions`.
3. Enter the WhatsApp dataset ID and Test Events code from Meta Events Manager, then save them.
4. Note that the owner selected the current dataset with a Test Events code and accepted that the event may still affect measurement or targeting.
5. From an approved test Click-to-WhatsApp setup, send a message to the connected WhatsApp Business number.
6. Ask the customer to reply with a clear statement that explicitly agrees to share WhatsApp conversion-event data with Meta. A general “yes” or appointment confirmation must not grant consent. Confirm the consent status and evidence reference in the associated attribution record.
7. Create or qualify the maintenance request in the same WhatsApp conversation and verify its event in the UberFix event list.
8. Use the manual Test Events button only after the customer has consented and the owner has entered the correct dataset ID and test code. Record the actual response and confirm the test entry in Events Manager.

## Do not claim

- Do not claim that Meta permission is approved unless the Meta App Dashboard confirms it.
- Do not assume a `test_event_code` keeps an event out of Meta processing or production measurement.
- Do not present an event as production-delivered based on a Test Events response.
- Do not use customer data without a recorded consent event.