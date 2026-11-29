# Security policy — Nattafiq (summary)

The full security and trust architecture is the source of truth:
`docs/source/Nattafiq_Security_Trust_Architecture_v1.0_AR.md`, with
corrections in `docs/source/Nattafiq_Technical_Design_API_Contracts_v1.0_AR.md`
and contradictions recorded in `docs/CONTRADICTIONS.md`.

## Headlines

- **No financial custody in MVP.** No prepayment, deposit, escrow, payment
  gateway, or platform-held money. Public groups are COD only.
- **Organizer-reported ≠ platform-verified.** Supplier acceptance and
  payment acknowledgments are reports by the parties, never bank
  verification and never a platform guarantee.
- **Deny by default.** Actor comes from the session, never the request body.
  Private resources return a generic NOT_FOUND to unauthorized callers.
- **Private payment instructions** are AES-256-GCM encrypted, versioned,
  and bound to a specific group + offer version. If no verified encryption
  key is configured, private external-organizer payment is **disabled** —
  never stored in plaintext.
- **Admin** requires MFA and recent re-verification; admin sessions are
  30 min idle / 8 h absolute (server-side, where the provider allows).
  Admin accounts are provisioned out-of-band; no self-registration for
  admin roles.
- **Secrets** live only in provider secret stores and protected CI.
  No secrets in git, logs, screenshots, or preview URLs.
- **Rate limits** are persistent (PostgreSQL buckets), not memory-only.
  Sensitive writes fail closed when the limiter is unavailable.
- **Reporting:** use the in-product report flow (B01) or contact the
  founder. Do not include secrets, tokens, or personal data in reports.
  Vulnerabilities: report privately to the founder; do not open public
  issues with exploit details.
