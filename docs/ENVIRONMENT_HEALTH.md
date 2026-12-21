# Environment and integration health

Admin route: `/admin/environment-health`. The page uses the existing Arabic
administrative layout and is exposed in the sidebar only to owners/admins.
The Edge Function verifies the caller's Supabase session and its authoritative
`user_roles` record before reading any configured variable or probing a provider.
No values, digests, request URLs, response bodies or raw errors leave the function.

## Inventory and interpretation

The fixed allowlist includes all 99 names in the 2026-12-21 Supabase production
inventory, plus 11 additional missing/alias names observed in the report and app.
It covers deployed Edge Function environment variables; it does not read the
server's separate local .env or a browser build environment. Keep
`inventory.ts` synchronized when adding new secrets. Some aliases are optional:
a red missing row does not necessarily indicate a broken integration.

- **Connected:** authentication and the expected read-only response succeeded.
- **Failed:** the specific probe failed. Some valid restricted keys cannot read
  metadata (HTTP 401/403); this does not by itself prove expiration.
- **Missing:** no nonblank environment value was found.
- **Configured / blocked:** presence only or a missing dependency. No connection
  is implied. Multi-variable probes are joint tests, not proof that each
  credential independently works; a shared credential is not marked connected
  if another applicable probe fails.

The checks use Supabase Auth/database role lookup, Meta/WhatsApp resource reads,
OpenAI and DeepSeek model lists, ElevenLabs user metadata, Gemini model listing,
Resend domains, Jotform user metadata, Mapbox token validation, Azure model
metadata and identity token acquisition, ETA token acquisition (test and
production credentials treated separately), Twilio account metadata, Cloudinary
ping, Redis PING, and Migadu IMAP login. They do not send email, SMS or WhatsApp,
request model generation, load billable Maps routing, create payment
transactions, fetch mailbox contents, or change application data. For provider
credentials without a verified safe probe (including PayTabs, Google Maps,
S3, Daftra, Kapso, Magicplan, Autonoma and Seafile), the UI explicitly reports
presence only instead of falsely claiming connectivity. Provider rate limits and
network access policy may affect tests.

The initial visit and the manual refresh button trigger scans; automatic periodic
provider polling is intentionally disabled. Six checks at most run concurrently,
requests have bounded deadlines, and same-isolate duplicate scans coalesce for
15 seconds. No persistence or database schema change is made.

## Verification / deployment

Unit tests live at `supabase/functions/environment-health/checks_test.ts`.
From the repository root run the existing checks and the Edge test:

```bash
npm run typecheck
npm run lint
npm run test:unit
deno test supabase/functions/environment-health/checks_test.ts
```

Once reviewed and merged, deploy only this function to the verified UberFix
project, then deploy the normal frontend build:

```bash
supabase functions deploy environment-health --project-ref zrrffsjbfkphridqyais
npm run build
```

Verify a real owner/admin can scan from the page, a normal customer receives
403 from the function, and a missing/invalid credential is reported accurately.
This implementation has not been executed against production APIs during coding.
