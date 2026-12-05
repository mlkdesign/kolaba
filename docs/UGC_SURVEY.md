# UGC research deployment — 2026-12-05

- Public survey: https://kolaba.app/review
- Admin: https://kolaba.app/admin/#/survey (existing administrator/password)
- Homepage: Coming soon; previous presentation: https://kolaba.app/invest
- Companion frontend: mlkdesign/kolaba-invest, feature/ugc-survey.
- D1 additive migration: 0024_ugc_survey.sql. No app records or schema semantics changed.
- Public POST /v1/survey validates version, locale, required answers, choice IDs, Other text,
  exclusive none choices, size, email, honeypot; rate limited. UUID makes retries idempotent.
- GET /v1/admin/survey/summary and /responses use existing requireAdmin middleware. Responses
  include optional contacts, pagination, language and contacts filter. Nothing is publicly readable.
- Stable multilingual schema: shared/survey.ts. Must exactly match frontend src/research/schema.ts.
- Tests: npx tsc -p . --noEmit; node tests/survey-local.mjs (local only).
- Opt-in production smoke: SURVEY_PRODUCTION_SMOKE=1 node tests/survey-production-smoke.mjs.
  This submits one synthetic record and always removes only its UUID. It never authenticates as an admin.

Verified: local full browser submission; protected admin graphs, language filter, contact list and CSV;
production persisted response and deduplication (synthetic response removed). No production administrator
password was requested or reset. Live admin login page verified; authenticated dashboard checked on local fixtures.

Deployment: API 1fa13b64-93ca-4d45-bf37-3193487fd4cc; landing 2fb158ba-8181-42df-9660-99bfbc0d2911.
Previous API: 115d9242-c7ee-4799-a954-397e3e879df8; landing: 3b47fa43-94cd-40b3-9b94-b955f47d8a1e.
Rollback application versions only; retain additive table and real research responses.
