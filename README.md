# Moment Cover

Insurance at the moment of need, built for the Paytm Build for India AI Hackathon.
A payment creates a risk moment (a flight, a new phone). The system detects it, prices a micro-cover transparently,
writes a calm offer in the user's language, sells it in a few taps with consent, and settles claims with full audit.

**Stack:** Turborepo + Bun workspaces monorepo — Next.js 15 (`frontend`), Expo React Native (`apps/mobile`), shared TypeScript contracts (`packages/contracts`), Express on Bun (`backend` + outbox `worker`), PostgreSQL 16. Claude API is optional.

## Monorepo layout

- `packages/contracts` — `@moment-cover/contracts`: shared Zod schemas, API DTOs, product catalog, GST/INR helpers, and business simulator math.
- `backend` — API server + `src/worker.ts` outbox consumer + versioned SQL migrations (`src/migrations/`).
- `frontend` — Web Customer app (`:5002`), Business simulator (`/simulator`), Ops console (`/ops`).
- `apps/mobile` — Expo Router React Native customer app (iOS / Android) with `OfferSheet`, native camera damage capture, offline claim drafts, biometrics, haptics, and multilingual speech.

## Run it (5 minutes)

```bash
docker compose up -d                       # PostgreSQL on :5439 (change the port in docker-compose.yml and DATABASE_URL if needed)
bun install                                # links all workspaces (@moment-cover/contracts, backend, frontend, apps/mobile)

cd backend
cp .env.example .env                       # add ANTHROPIC_API_KEY to enable Claude (optional)
cd ..
bun run dev:api                            # migrates + seeds automatically, API on :4000
bun run dev:worker                         # optional: background outbox consumer (FOR UPDATE SKIP LOCKED)
bun run dev:web                            # web app on http://localhost:5002
bun run dev:mobile                         # Expo mobile app (iOS / Android simulator or Expo Go)
```

- Customer app: http://localhost:5002 · Business simulator: http://localhost:5002/simulator · Ops console: http://localhost:5002/ops
- Ops endpoints: `/api/ops/reconcile` (double-entry ledger check), `/api/ops/health/metrics` (LLM fallback, outbox backlog, audit shards, latency), `/api/ops/audit/verify` (streaming O(1)-memory sharded chain verifier).
- Production flight webhook: `POST /api/webhooks/flight-status` (HMAC-SHA256 verified with `X-Webhook-Timestamp` + `X-Webhook-Signature`).
- Tests: `bun run typecheck` (Turborepo cached across all 4 packages) · `bun run test:api` (unit tests) · Postgres concurrency + fintech suite: `bun run test:db` · full journey: `bun run e2e` (26 checks, needs the API running, safe to re-run).

Without `ANTHROPIC_API_KEY` everything works: offers use vetted templates (English, Hindi, Kannada) and damage photos are skipped
with a risk penalty. With a key, Claude writes the offers (validated against guardrails) and reads damage photos.

## Standout features

1. **Auto-protect (insurance as the default).** One switch, a monthly cap you choose, a notice for every purchase and a 10-minute undo with full refund.
2. **Business simulator.** Sliders for volume, conversion, premium, commission and claims. Shows profit, insurer loss ratio, break-even conversion and a 24-month profit curve.
3. **Voice and payout moment.** Offers are read aloud and claims can be dictated in English, Hindi or Kannada (Chrome Web Speech API). Approved claims credit the wallet with a live balance animation and a spoken confirmation.

## What is real vs simulated

| Real | Simulated for the demo |
| --- | --- |
| Moment detection, suppression rules, pricing, wallet ledger, auto-protect, consent ledger, policy issue, claims rules, fraud scoring, human review, hash-chained audit, idempotency, RBAC, metrics, Postgres | Payments (no real UPI), the flight data feed (a button posts the event), payout (marked paid), login (demo tokens, replace with Paytm SSO) |

See `docs/ARCHITECTURE.md` for the design and `docs/DEMO.md` for the 5-minute walkthrough.
