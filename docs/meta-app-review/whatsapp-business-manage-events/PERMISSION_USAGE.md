# Permission Usage

## Permission requested

UberFix requests `whatsapp_business_manage_events` only to send supported Business Messaging conversion events for customer outcomes that began in a Click-to-WhatsApp advertising conversation.

## How it is used

When a WhatsApp inbound webhook contains a referral with `ctwa_clid`, UberFix records the click identifier and later links it to a WhatsApp-originated maintenance request. Relevant outcomes may include `LeadSubmitted`, `QualifiedLead`, `OrderCreated`, `Purchase`, `OrderDelivered`, `OrderCanceled`, and `RatingProvided`.

`Purchase` is eligible only after a payment transaction is confirmed as paid. Other-channel requests, events without a valid click attribution, expired attribution, and events without recorded customer consent are not eligible.

The seven event names above are included in Meta's current Business Messaging event list. The WhatsApp sample uses `whatsapp_business_account_id` and `ctwa_clid` in `user_data`, and the event API uses the dataset's `/events` endpoint. See [Meta's onboarding guide](https://developers.facebook.com/documentation/ads-commerce/conversions-api/business-messaging).

## Data minimization and consent

Conversion records do not copy message text, customer names, email addresses, or raw phone numbers. A one-way phone digest is used only to link the incoming attribution to a request. The `ctwa_clid` is held in a service-role-only table and is included in a test payload only after explicit consent is recorded.

The customer records consent by sending a clear WhatsApp text that explicitly agrees to share conversion-event data with Meta. A generic “yes”, appointment confirmation, or service approval is not accepted. The webhook stores the message id and a one-way digest of the consent text, not the text itself. A clear refusal records a denial and keeps associated events skipped.

## Environment safety

Production event delivery is disabled. The implemented sender supports only the configured Meta Test Events code and leaves the business event pending after a test response. A test acceptance is not evidence of production attribution or permission approval.