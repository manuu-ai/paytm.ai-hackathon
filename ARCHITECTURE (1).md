# Architecture

Design principle: **the LLM writes words, rules decide money.** Claude is used for offer copy and photo reading,
both behind validators with deterministic fallbacks. Eligibility, pricing, payouts and rejections never depend on an LLM.

## 1. System overview

```mermaid
flowchart TB
  subgraph Clients [Next.js]
    C[Customer app]
    O[Ops console]
  end
  subgraph API [Express on Bun]
    GW[Auth, validation, rate limits, idempotency]
    SP[Compliance spine: consent, audit chain, human review]
    ME[Moment engine]
    PR[Pricing]
    OW[Offer writer]
    CE[Claims engine]
  end
  DB[(PostgreSQL)]
  LLM[Claude API]
  FF[Flight status feed]
  C --> GW
  O --> GW
  GW --> SP
  SP --> ME
  SP --> PR
  SP --> OW
  SP --> CE
  ME --> DB
  PR --> DB
  OW --> LLM
  CE --> FF
  CE --> LLM
  SP --> DB
```

## 2. Offer pipeline (payment to policy)

```mermaid
sequenceDiagram
  participant U as Customer app
  participant A as API
  participant M as Moment engine
  participant P as Pricing
  participant W as Offer writer
  participant D as Postgres
  U->>A: POST /transactions (payment event)
  A->>M: detect(category, amount, meta, consent, fatigue, cooldown)
  alt no moment or suppressed
    M-->>A: reasons, suppressedBy
    A->>D: transaction + audit (offer.suppressed)
  else eligible
    A->>P: price(product, meta)
    P-->>A: premium, cover, factor breakdown
    A->>W: write offer (facts only)
    W-->>A: message (Claude validated, else template)
    A->>D: transaction + offer + audit (one DB transaction)
  end
  A-->>U: detection trace + offer
  U->>A: POST /offers/:id/accept (Idempotency-Key, explicit consent)
  A->>D: lock offer, consent record, policy, audit
```

## 3. Claims decision logic

```mermaid
flowchart TD
  S[Claim or data-feed event] --> K{Kind}
  K -->|Parametric flight delay| P1[Checks: active, flight match, window, bought 1h+ before departure]
  P1 --> P2{Delay at least 120 min or cancelled}
  P2 -->|No| N[No payout, event logged]
  P2 -->|Yes, checks pass| PA[Auto-approve: 50% at 120 min, 100% at 240 min or cancelled]
  P2 -->|A check failed| HR
  K -->|Device damage| D1[Rules: active, period, covered peril, within limit]
  D1 --> D2[Risk score from weighted signals incl. photo vision and duplicate invoice]
  D2 --> D3{Rules pass and score below 0.35}
  D3 -->|Yes| DA[Auto-approve, minus 10% deductible]
  D3 -->|No| HR[Human review queue]
  HR --> H{Reviewer decision, note required}
  H -->|Approve| AP[Paid]
  H -->|Reject| RJ[Rejected]
```

The system can auto-approve but can never auto-reject. Every rejection is a human decision with a written note.

## 4. Data model

```mermaid
erDiagram
  USERS ||--o{ TRANSACTIONS : makes
  USERS ||--o{ CONSENTS : records
  TRANSACTIONS ||--o| OFFERS : triggers
  OFFERS ||--o| POLICIES : becomes
  POLICIES ||--o{ CLAIMS : has
  USERS ||--o{ CLAIMS : files
  AUDIT_LOG {
    bigint id PK
    text actor
    text action
    text prev_hash
    text hash
  }
```

`audit_log` references entities by id only and is protected by a database trigger that blocks UPDATE and DELETE.

## 5. Banking-grade controls implemented

| Control | Where | Why it matters |
| --- | --- | --- |
| Hash-chained, append-only audit trail | `lib/audit.ts`, DB trigger | Tamper evidence; `/ops/audit/verify` recomputes the chain |
| Consent ledger with text versions | `consents` table | Purpose-limited use of transaction data; withdraw anytime |
| Suppression rules (consent, fatigue cap, 7-day decline cooldown, already covered) | `domain/moments.ts` | Nudge, not pitch; mis-selling protection |
| Explainable pricing and decisions | `pricing.ts`, `claims.ts` | Every multiplier and every check is shown to user and reviewer |
| LLM guardrails | `offerWriter.ts` | Price must match, no guarantee language, numbers whitelisted, else template |
| Human in the loop for rejections | `claims.ts`, review route | Regulatory fairness; AI never denies a claim alone |
| Idempotency keys | `idempotent()` | No double policy or double claim on retries |
| RBAC and object-level authorisation | `lib/auth.ts` | Customers only see their own data; ops endpoints are role-gated |
| Input validation, rate limits, secure headers, CORS allowlist, parameterised SQL | `app.ts` | OWASP basics |
| Atomic multi-table writes | `tx()` | State change and audit entry commit together or not at all |
| PII minimisation | masked phone, images not stored (hash + size only) | Data protection |

## 6. Production path (what we would do next)

Replace demo auth with Paytm SSO and mTLS between services; move the flight feed to a real aviation data webhook with signature checks;
add insurer integration for policy issuance and payouts via UPI; encrypt PII columns; add queue-based claim processing and
observability (OpenTelemetry); run the pricing table through the insurer's actuarial review and file products with the insurer for IRDAI approval.
