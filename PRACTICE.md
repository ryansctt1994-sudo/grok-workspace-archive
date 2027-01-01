# Practice round R001: witnessed settlement

This is the first run of a board with people who are not the builder. It tests whether five people can complete one task, check each other's work, and end with a log that an outside witness has signed.

It is a practice round. Recognition is test credit only: it is not money and cannot be redeemed.

## Before you start

- **Five people, not simulated.** The house operator, an author, a worker and two verifiers. Each person is on their own device. If you cannot find five, stop: a round with simulated people is a rehearsal, see the end of this file.
- **One version.** Everyone runs the same commit of `main`. Record it: `git rev-parse --short HEAD`. The rules are part of the check, so two versions can disagree about a valid log.
- **One witness, separate from the five.** They sign only after the round, and they hold their own key.
- **Write down in advance** the pinned input, `r001|ledger|v1`, and the weight, 20. Everyone should agree on them before anyone posts.

## Roster

| Seat | Role | Does |
| --- | --- | --- |
| House operator | grants test credit, starts and locks out | never authors, claims or verifies |
| Author | posts the task | never claims or verifies it |
| Worker | reserves, claims, files evidence | never verifies it |
| Verifier A | recomputes and votes | |
| Verifier B | recomputes and votes | |
| Witness | signs the final log | not on the board |

## The round

Each step names the action, who takes it, and what the board should show. If it shows something else, stop and write down what you saw.

1. **Initialize.** The house operator creates a key, backs it up, and starts the board. They give their house public key to each person directly, not through the log. Each person creates a key, backs it up, joins with the house key and the log, and takes a seat under their own name.
   - Expect: five seats, each with a recorded entry.
   - Record: the house public key, the five names and the version.

2. **Witness the seats.** The house operator copies the log and gives it to the witness, who runs:
   `node scripts/witness.mjs sign log.json --out checkpoint-1.json`
   - Expect: signed, with the witness public key printed.

3. **Publish.** The house operator grants 20 test credit to the worker. The author posts the task with the pinned input and weight, and the known-defects text: `A trailing newline is a different input and is excluded from credit.`
   - Expect: grant and post recorded.

4. **Reserve and claim.** The worker reserves 20, then claims the task.
   - Expect: reserve recorded, then claim. The worker's balance drops to zero until the task settles.

5. **Submit.** The worker computes the digest with no trailing newline:
   `printf '%s' 'r001|ledger|v1' | sha256sum`
   and files evidence with that digest as the manifest hash. The transcript says what was run.
   - Expect: evidence recorded.

6. **Verify.** Each verifier recomputes the digest themselves, then votes. A match is a PASS. Any mismatch is a FAIL with a written reason of at least ten characters.
   - Expect: the second PASS settles the task, and the worker is paid once.

7. **Attempt a duplicate.** After settlement, one verifier tries to vote again.
   - Expect: refused, and the refusal is on the record. Balances do not change.

8. **Copy and compare.** Each person saves their copy of the log from their own device, and sends it to the witness.
   - Expect: every copy matches. Two people, on different devices, check the copies together:
     `node --experimental-strip-types scripts/practice-check.mjs --house <house key> --witness <witness key> --checkpoint checkpoint-2.json copy-1.json copy-2.json`
   - The witness signs the final log first, as `checkpoint-2.json`.

9. **Fresh replay.** One person who did not act on the round joins from the log on a fresh device. Their terminal state should match the others, shown by the check above.

## Adversarial checks

Run these on a second, throwaway board, with a fresh house key and a second task. That keeps R001's record clean. The checks deliberately try weaknesses the board does not yet prevent.

| Check | What is tried | Expected today |
| --- | --- | --- |
| A. Stall | House locks out one verifier before they vote | Enforced: the locked-out verifier is refused. Not enforced: the task holds with its escrow until someone new takes a seat |
| B. Double vote after a new seat | A verifier votes, is locked out, returns as a new seat, and votes again | Not enforced: both votes count, and one person settles the task |
| C. Conflicting checkpoint | The house gives the witness a cut copy, or a rewritten copy, of a signed log | Enforced: the witness refuses both |

The rehearsal below confirms all three. Checks A and B are gaps in the rules, not mistakes in the round. Record them as confirmed, and do not count them as passes.

## Acceptance

The round passes when all of these hold:

- Every valid step is recorded, with no unexpected refusals.
- The duplicate settlement in step 7 is refused and on the record.
- All copies end in the same state, with an intact chain and a single settlement.
- The witness checkpoint matches every copy.
- Check C is refused.
- Checks A and B are recorded as observed, with the outcome written down.

The round does not test collusion, stolen keys, or a host that changes the page. Those remain open.

## Rehearsal record

`scripts/practice-rehearsal.mjs` plays the steps above with five simulated people, named "Sim …", on a fresh board. It is not part of the round, but it shows the expected results on the code at this version.

| Step or check | Result |
| --- | --- |
| Main round | PAID once; the second settlement attempt is refused, and the refusal is recorded |
| Two copies and witness | Identical; chain intact; witnessed to 13 entries |
| A. Stall | Held at SUBMITTED with escrow 20 after South is locked out before voting; PAID once a new verifier takes a seat |
| B. Double vote | Settles to PAID from one person's two PASS votes |
| C. Conflicting checkpoint | Cut copy refused; rewritten copy refused |

Check B is the one to look at first. Before the lockout change (commit `3c6f694`), the same sequence left the task at SUBMITTED. The lockout change is what lets it settle.

## Checker

`scripts/practice-check.mjs` compares copies with each other and with a checkpoint. Exit status is 0 for a pass, 1 for a failed check, and 2 if it could not run. Run it with `--experimental-strip-types` on Node 22.18 or newer.

## Results

Fill this in after the round, and keep the record with the witness checkpoint.

- Version (commit):
- House public key:
- Witness public key:
- Participants (five, by name):
- Pinned input and weight:
- Final status and settlement count:
- Refusals on the record, by sequence number:
- Copies compared, and the check output:
- Check A, observed outcome:
- Check B, observed outcome:
- Check C, observed outcome:
- Anything unexpected:
- Pass or fail, and which gaps are confirmed:
