# OPEN BOARD v0.1 — clean-room local prototype
**2027-01-01 · CANDIDATE_UNRATIFIED · local only, no deploy/spend/external · test credit**
Standing unchanged: R4 definition pending · E2 · W0 · O0 · V008 HOLD. Same-operator.

## Built (from VISION.md, no third-party proprietary material)
- `board.py` — stdlib only. Single hash-chained log (one sequence space, receipts in-log, no prose-only leg), escrow funded before claim, exactly-once PAID/REFUNDED, verifier ≠ worker/author/operator, duplicate verifier rejected, 1-1 split waits third verifier, criteria required, evidence manifest+raw-log hashes required (absence ≠ pass), known-defects field, revocation lockout, secrets never logged (HMAC prototype stand-in for DID keys).
- `test_board.py`, `demo.py`, `logs/`.

## Verified (this lane, normal + -O)
- Tests **11/11 PASS** both modes: happy paid exactly-once, separation, duplicate verifier, split/third, refund, escrow-first+criteria, absence evidence, revoke lockout, log tamper detected, secret not logged, author cannot claim.
- Mutants **3/3 killed by assertion message**: M1 separation removal, M2 double-settle, M3 absence evidence.
- Demo: register→fund→claim→submit→2 pass verdicts→PAID 1→revoke→lockout; log 12 entries verify ok.

## NOT implemented / not production
Real DID/Ed25519 keys, persistence, network/API, commit-reveal verdicts, stake/bonds/Sybil, challenge window timers, appeal arbiter, custody/real money, split-view witnesses, privacy/selective payload. HMAC secret is prototype auth only.
Next: persistence + signed envelopes, BREAK-OWN-GATE bounty design, name/verifier-selection owner decisions from VISION.
