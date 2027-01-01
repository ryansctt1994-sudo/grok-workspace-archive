import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { IDS, SECRETS, STAGES } from "./demo.ts";
import * as engine from "./engine.ts";
import {
  apply,
  confirmSeat,
  fingerprint,
  fold,
  secretLeak,
  tamperCopy,
  verifyChain,
  HOUSE_ID,
} from "./engine.ts";

const stage = (id: string) => {
  const found = STAGES.find((item) => item.id === id);
  if (!found) throw new Error(`missing stage ${id}`);
  return found;
};

describe("open board", () => {
  it("pays exactly once on two passes", () => {
    const settled = stage("settled");
    const state = fold(settled.log);
    assert.equal(state.chain.ok, true);
    assert.equal(settled.log.length, 12);
    const task = state.tasks[0]!;
    assert.equal(task.status, "PAID");
    assert.equal(state.balances[IDS.worker], 20);
    assert.equal(task.escrow, 0);
    const again = apply(settled.log, settled.try!.command, settled.vault);
    assert.equal(again.ok, false);
    assert.equal(again.reason, "already settled");
    assert.equal(again.state.balances[IDS.worker], 20);
    assert.equal(again.state.tasks[0]!.verdicts.length, 2);
  });

  it("keeps the author, the worker, and the house out of the verifier seat", () => {
    const house = stage("house");
    const refused = apply(house.log, house.try!.command, house.vault);
    assert.equal(refused.reason, "house operator cannot claim, author, or verify");
    const author = stage("author");
    const taskId = fold(author.log).tasks[0]!.id;
    const claimed = apply(author.log, { type: "VERDICT", actorId: IDS.author, taskId, vote: "PASS" }, author.vault);
    assert.equal(claimed.ok, false);
  });

  it("rejects a duplicate verifier before settlement", () => {
    const duplicate = stage("duplicate");
    const state = fold(duplicate.log);
    assert.equal(state.tasks[0]!.status, "SUBMITTED");
    assert.equal(state.balances[IDS.worker], 0);
    const again = apply(duplicate.log, duplicate.try!.command, duplicate.vault);
    assert.equal(again.reason, "duplicate verifier");
    assert.equal(again.state.tasks[0]!.verdicts.length, 1);
    assert.equal(again.state.balances[IDS.worker], 0);
  });

  it("holds a 1-1 split until a third verifier", () => {
    const split = stage("split");
    const state = fold(split.log);
    const task = state.tasks[0]!;
    assert.equal(task.status, "SPLIT");
    assert.equal(task.escrow, 20);
    assert.equal(state.balances[IDS.worker], 0);
    const third = apply(split.log, split.try!.command, split.vault);
    assert.equal(third.ok, true);
    assert.equal(third.reason, "escrow released exactly once");
    assert.equal(third.state.tasks[0]!.status, "PAID");
    assert.equal(third.state.balances[IDS.worker], 20);
    assert.equal(third.state.tasks[0]!.escrow, 0);
  });

  it("refunds exactly once on two fails", () => {
    const refund = stage("refund");
    const state = fold(refund.log);
    assert.equal(state.tasks[0]!.status, "REFUNDED");
    assert.equal(state.balances[IDS.author], 40);
    assert.equal(state.balances[IDS.worker], 0);
    const again = apply(refund.log, refund.try!.command, refund.vault);
    assert.equal(again.reason, "already settled");
    assert.equal(again.state.balances[IDS.author], 40);
  });

  it("requires escrow and criteria before work", () => {
    const escrow = stage("escrow");
    const claim = apply(escrow.log, escrow.try!.command, escrow.vault);
    assert.equal(claim.reason, "escrow must be funded before claim");
    assert.equal(claim.state.tasks[0]!.status, "OPEN");
    const criteria = stage("criteria");
    const post = apply(criteria.log, criteria.try!.command, criteria.vault);
    assert.match(post.reason, /criteria required/);
    assert.equal(post.state.tasks.length, 0);
  });

  it("does not treat missing evidence as a pass", () => {
    const absence = stage("absence");
    const filed = apply(absence.log, absence.try!.command, absence.vault);
    assert.match(filed.reason, /absence is not a pass/);
    assert.equal(filed.state.tasks[0]!.status, "CLAIMED");
    assert.equal(filed.state.tasks[0]!.manifestHash, null);
  });

  it("refuses a pass on the disclosed newline defect", () => {
    const mismatch = stage("mismatch");
    const pass = apply(mismatch.log, mismatch.try!.command, mismatch.vault);
    assert.match(pass.reason, /not a pass/);
    assert.equal(pass.state.tasks[0]!.status, "SUBMITTED");
    assert.equal(pass.state.balances[IDS.worker], 0);
  });

  it("locks out a revoked key", () => {
    const lockout = stage("lockout");
    assert.equal(fold(lockout.log).principals.find((item) => item.id === IDS.worker)?.revoked, true);
    const post = apply(lockout.log, lockout.try!.command, lockout.vault);
    assert.equal(post.reason, "revoked key is locked out");
    assert.equal(post.state.tasks.length, 1);
  });

  it("detects a one-byte tamper and leaves the live chain intact", () => {
    const settled = stage("settled");
    assert.equal(verifyChain(settled.log).ok, true);
    const broken = verifyChain(tamperCopy(settled.log));
    assert.equal(broken.ok, false);
    if (!broken.ok) assert.equal(broken.reason, "hash mismatch");
    assert.equal(verifyChain(settled.log).ok, true);
  });

  it("never writes a vault secret into the public log", () => {
    const settled = stage("settled");
    const author = stage("author");
    const refused = apply(author.log, author.try!.command, author.vault);
    for (const log of [settled.log, refused.log]) {
      assert.deepEqual(secretLeak(log, Object.values(settled.vault)), []);
    }
    const blob = JSON.stringify(settled.log);
    assert.equal(blob.includes(SECRETS.author), false);
    assert.equal(blob.includes(fingerprint(SECRETS.author)), true);
    const signed = confirmSeat(refused.log, IDS.author, SECRETS.author);
    assert.equal(signed.bad, 0);
    assert.ok(signed.ok >= 1);
    assert.equal(confirmSeat(settled.log, HOUSE_ID, SECRETS.author).bad > 0, true);
  });

  it("refuses the author's own claim", () => {
    const author = stage("author");
    const claim = apply(author.log, author.try!.command, author.vault);
    assert.equal(claim.reason, "author cannot claim");
    assert.equal(claim.state.tasks[0]!.status, "FUNDED");
    assert.equal(claim.state.tasks[0]!.claimerId, null);
  });
});

describe("mutants", () => {
  it("M1 separation removal is killed by the house refusal", () => {
    const house = stage("house");
    const refused = apply(house.log, house.try!.command, house.vault);
    assert.equal(refused.ok, false);
    assert.equal(refused.reason, "house operator cannot claim, author, or verify");
    assert.equal(refused.state.tasks[0]!.verdicts.length, 0);
    assert.equal(refused.state.tasks[0]!.status, "SUBMITTED");
  });

  it("M2 double-settle is killed by already-settled and an unchanged balance", () => {
    const settled = stage("settled");
    const before = fold(settled.log).balances[IDS.worker];
    const again = apply(settled.log, settled.try!.command, settled.vault);
    assert.equal(again.ok, false);
    assert.equal(again.reason, "already settled");
    assert.equal(again.state.balances[IDS.worker], before);
    assert.equal(again.state.tasks[0]!.status, "PAID");
  });

  it("M3 absence evidence is killed because an empty package is not a pass", () => {
    const absence = stage("absence");
    const filed = apply(absence.log, absence.try!.command, absence.vault);
    assert.equal(filed.ok, false);
    assert.equal(filed.reason, "evidence manifest and raw-log hash required — absence is not a pass");
    assert.equal(filed.state.tasks[0]!.status, "CLAIMED");
    assert.equal(filed.state.tasks[0]!.manifestHash, null);
  });
});

describe("engine surface", () => {
  it("does not export a house secret", () => {
    assert.equal("HOUSE_SECRET" in engine, false);
    const source = readFileSync(new URL("./engine.ts", import.meta.url), "utf8");
    assert.equal(source.includes("HOUSE_SECRET"), false);
    assert.equal(source.includes("proto-v0-house-key"), false);
  });
});
