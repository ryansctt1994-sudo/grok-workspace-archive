import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HOUSE_PUBLIC_KEY, IDS, SECRETS, STAGES } from "./demo.ts";
import { apply, genesisEntry, HOUSE_ID, seal, verifyChain, type LogEntry } from "./engine.ts";
import { publicKeyOf } from "./sign.ts";
import {
  checkAgainstWitness,
  parseCheckpoint,
  signCheckpoint,
  witnessLog,
  type Checkpoint,
  type WitnessProblem,
} from "./witness.ts";

const SECRET = "a-witness-key-the-house-does-not-hold";
const AT = "2027-01-01T01:00:00.000Z";
const LATER = "2027-01-01T02:00:00.000Z";
const trust = { witnessKey: publicKeyOf(SECRET), houseKey: HOUSE_PUBLIC_KEY };

const stage = (id: string) => STAGES.find((item) => item.id === id)!;
const settled = stage("settled");
const refunded = stage("refund").log;
const grown = apply(
  settled.log,
  { type: "MINT", actorId: HOUSE_ID, toId: IDS.author, amount: 1, at: AT },
  settled.vault,
).log;
const checkpoint = signCheckpoint(settled.log, SECRET, AT);

const refuses = (log: LogEntry[], saved: Checkpoint, problem: WitnessProblem, reason: RegExp) => {
  const result = checkAgainstWitness(log, saved, trust);
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.problem, problem);
  assert.match(result.reason, reason);
};

describe("checking a log against a witness", () => {
  it("accepts the log it signed, and a longer one that extends it", () => {
    assert.deepEqual(checkAgainstWitness(settled.log, checkpoint, trust), {
      ok: true,
      size: 12,
      newer: 0,
    });
    assert.deepEqual(checkAgainstWitness(grown, checkpoint, trust), {
      ok: true,
      size: 12,
      newer: 1,
    });
  });

  it("catches every cut, which the chain check alone calls intact", () => {
    for (let length = 1; length < settled.log.length; length++) {
      const cut = settled.log.slice(0, length);
      assert.equal(verifyChain(cut, HOUSE_PUBLIC_KEY).ok, true);
      refuses(cut, checkpoint, "cut", new RegExp(`witness saw 12, this log has ${length}$`));
    }
    refuses(settled.log.slice(0, -1), checkpoint, "cut", /^1 entry missing/);
  });

  it("catches a cut that was refilled to the same length or longer", () => {
    let refilled = settled.log.slice(0, -1);
    for (let i = 0; i < 2; i++) {
      refilled = apply(
        refilled,
        { type: "MINT", actorId: HOUSE_ID, toId: IDS.author, amount: 1, at: AT },
        settled.vault,
      ).log;
      assert.equal(verifyChain(refilled, HOUSE_PUBLIC_KEY).ok, true);
      refuses(refilled, checkpoint, "rewritten", /first 12 entries are not the ones/);
    }
  });

  it("refuses a log the house restarted", () => {
    const { body } = genesisEntry("unused-secret-for-shape");
    const houseSecret = settled.vault[HOUSE_ID]!;
    const genesis = seal(
      [],
      "GENESIS",
      HOUSE_ID,
      { ...body, publicKey: HOUSE_PUBLIC_KEY },
      houseSecret,
      LATER,
    );
    assert.equal(verifyChain([genesis], HOUSE_PUBLIC_KEY).ok, true);
    refuses([genesis], checkpoint, "other-log", /not the log/);
  });

  it("refuses a checkpoint from another key, or one that was edited", () => {
    refuses(
      settled.log,
      signCheckpoint(settled.log, SECRETS.north, AT),
      "untrusted",
      /different witness key/,
    );
    const shorter = settled.log.slice(0, -1);
    const edits: Partial<Checkpoint>[] = [
      { size: 11, head: shorter[10]!.hash },
      { at: LATER },
      { log: "x" },
      { sig: "zz" },
    ];
    for (const edit of edits) {
      refuses(shorter, { ...checkpoint, ...edit }, "bad-signature", /does not verify/);
    }
  });

  it("refuses a broken log and a log from another house", () => {
    const edited = settled.log.map((entry) => (entry.seq === 5 ? { ...entry, at: LATER } : entry));
    refuses(edited, checkpoint, "broken", /broken at seq 5: hash mismatch/);
    const other = checkAgainstWitness(settled.log, checkpoint, {
      ...trust,
      houseKey: trust.witnessKey,
    });
    assert.equal(
      !other.ok && other.reason,
      "the log is broken at seq 0: not the expected house key",
    );
  });
});

describe("reading a checkpoint", () => {
  it("survives being copied as text", () => {
    assert.deepEqual(parseCheckpoint(JSON.stringify(checkpoint, null, 2)), checkpoint);
  });

  it("turns away anything else", () => {
    const { sig: _sig, ...unsigned } = checkpoint;
    for (const value of [null, 7, [], {}, unsigned, { ...checkpoint, v: "v0" }]) {
      assert.equal(parseCheckpoint(JSON.stringify(value)), null);
    }
    for (const size of ["12", 0, -1, 1.5, null]) {
      assert.equal(parseCheckpoint(JSON.stringify({ ...checkpoint, size })), null);
    }
    assert.equal(parseCheckpoint("not json"), null);
  });
});

describe("being the witness", () => {
  const sign = (log: LogEntry[], history: Checkpoint[]) =>
    witnessLog(log, history, SECRET, HOUSE_PUBLIC_KEY, LATER);

  it("signs a first log and then only what extends it", () => {
    const first = sign(settled.log, []);
    assert.ok(first.ok && first.added);
    const next = sign(grown, [first.checkpoint]);
    assert.ok(next.ok && next.added);
    assert.equal(next.checkpoint.size, 13);
    assert.deepEqual(checkAgainstWitness(grown, next.checkpoint, trust), {
      ok: true,
      size: 13,
      newer: 0,
    });
  });

  it("returns the same checkpoint when nothing is new", () => {
    assert.deepEqual(sign(settled.log, [checkpoint]), { ok: true, checkpoint, added: false });
  });

  it("never signs a cut, a fork, or a broken log", () => {
    const reason = (log: LogEntry[], history: Checkpoint[]) => {
      const outcome = sign(log, history);
      return outcome.ok ? "signed" : outcome.reason;
    };
    assert.match(reason(settled.log.slice(0, -1), [checkpoint]), /1 entry missing/);
    assert.match(reason(refunded, [checkpoint]), /not the ones the witness signed/);
    assert.match(reason([], []), /broken at seq 0: log is empty/);
    const forged = seal(
      settled.log,
      "MINT",
      IDS.worker,
      { toId: IDS.worker, amount: 99 },
      SECRETS.worker,
      AT,
    );
    assert.match(reason([...settled.log, forged], [checkpoint]), /breaks a rule/);
  });

  it("stops when its own history was edited", () => {
    const outcome = sign(grown, [{ ...checkpoint, size: 1 }]);
    assert.equal(!outcome.ok && outcome.reason, "the witness signature does not verify");
  });
});
