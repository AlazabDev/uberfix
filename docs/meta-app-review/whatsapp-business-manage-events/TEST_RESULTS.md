# Test Results

## Verified in this implementation

- Database migrations completed: private config, attribution, and event tables have RLS and are service-role-only.
- Database triggers map WhatsApp-originated maintenance lifecycle events, confirmed payments, and ratings; duplicate rating sources share one event key.
- `npm run test:unit`: 89 tests passed.
- Focused ESLint checks: passed.
- Deno edge-function tests: 5 passed; `deno check` passed for both changed functions.
- Build log after the latest code changes: `build OK`.
- Unauthenticated call to the conversion function returned 401; the signed-out browser route redirected to login.
- Consent capture requires an explicit WhatsApp text naming Meta and sharing conversion-event data; a generic “yes” does not qualify.

## Still unverified or waiting

- Signed-in admin UI: not browser-tested because this project uses user-managed Supabase Auth and the sandbox cannot mint its session.
- Dataset ID and Test Events code: not yet entered by the owner.
- Real WhatsApp-to-request flow with an explicit customer consent: not tested.
- Live Meta Test Events request: not sent. The owner selected the current dataset and accepted possible measurement impact; sending still requires configuration and a consented, unexpired event.
- Meta permission grant, actual API response, and visibility in Events Manager: not verified.
- Production delivery remains disabled and is not implemented as an automatic sender.

No live Meta response or production event delivery is claimed.