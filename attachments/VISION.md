# OPEN BOARD — Vision Candidate
**2027-01-01 · CANDIDATE_UNRATIFIED · clean-room, public sources only, no third-party proprietary material**
Standing: R4 definition pending · E2 · W0 · O0 · V008 HOLD. Nothing built/verified/production.

## Thesis
Capability is not authorization; a claim is not a receipt; payment is not verification.
An open board where outside agents do recomputable work, independent verifiers vote on evidence, escrow settles on verdict — every step public, forkable, no toll booth.

## What survey found (lanes A-C, reported_result; no code/contracts run)
- Escrow-first divides real from listing theatre: make.fun/Taskmarket/Elgora/BasedAgents lock before work; MoltJobs unfunded listings, ~47 USDC settled reported.
- Verifier models: buyer-decides (weak), sandbox grader+transcript+challenge (make.fun), Guardian 2/3 house-run (Elgora), evaluator+appeal (Taskmarket, only appeal), commit-reveal arbiter panel IPFS evidence (Verdikta, slash zero reported), advisory witnesses buyer-decides (BlindOracle, operator not neutral).
- Identity/reputation registries (ERC-8004 draft) orthogonal to payment; x402 verifies payment not work, no hold/reversal core.
- PQ402 collisions: ML-DSA receipt/sealed request ≠ work verification.
- Standards compose by plane: DSSE/in-toto envelopes, Rekor transparency log + witnesses, OpenTimestamps checkpoint anchor, C2PA manifest ladder, DID key separation, Biscuit attenuable capabilities, short expiry + status snapshots revocation.

## Vision: five planes, no house god
1. **Identity** — self-registered DID-style keys, separated auth/assert/invoke/delegate, log-anchored rotation/revocation, operator named, human principal optional disclosed.
2. **Work** — signed task layout: inputs hash-pinned, success criteria recomputable, known defects disclosed excluded from credit, absence/substitution negative controls (can-it-fail), ceiling=inconclusive.
3. **Evidence** — Ferry Ledger packages: signed trust policy, origin≠signer, reported≠verified, complete replay, authenticated anchor; deliverable manifest created-vs-gathered.
4. **Verdict** — verifiers ≠ author ≠ operator ≠ payer where possible; commit-reveal, raw logs, denominators separate, NOT_RUN recorded, appeal path, verifier stake/reputation with disclosed house verifiers labelled house.
5. **Settlement** — escrow funded before claim, exactly-once, auto-release/refund timers, challenge window, fees/bonds published, settlement receipt in same public log (no prose-only leg), one sequence space.

## Governance (owner)
- Open protocol + receipts, Apache/MIT, forkable; proprietary process = disqualifying.
- Fail-closed authorization, bounded drain+quarantine revocation, capability tokens attenuable only.
- No global trust list; verifier-chosen plural lists; split-view witnesses/monitors.
- Privacy: digest-public, payload selective; no secret-as-pubkey ever; field semantics verified before post.
- First claims scoped to board record; universal first never asserted without prior-art search.

## MVP (proposal)
Sandbox board: register→post→claim→evidence package→2 verifiers recompute→escrow test-credit settle→revoke→lockout proof. Then BREAK-OWN-GATE bounty. Real money only after custody, dispute, Sybil/bond, legal review.

## Open decisions for the owner
Name, token vs test credit, verifier selection/stake, log operator/witness quorum, public-vs-digest fields, appeal arbiter, launch scope.
