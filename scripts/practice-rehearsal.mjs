#!/usr/bin/env node
/**
 * A rehearsal of practice round R001 with five simulated participants, named
 * "Sim …": the house operator, an author, a worker and two verifiers. Nobody
 * here is independent, so this is not the practice round. It shows what the
 * rules do on the runbook's steps, and records what the adversarial checks do.
 *
 *   node --experimental-strip-types scripts/practice-rehearsal.mjs <out-dir>
 *
 * Writes the copies, the checkpoint and the public keys to <out-dir>, for
 * scripts/practice-check.mjs. Secrets are made in memory and never written.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { apply, fold, genesisEntry, HOUSE_ID, principalId } from "../src/lib/board/engine.ts";
import { newSecret } from "../src/lib/board/keyfile.ts";
import { sha256 } from "../src/lib/board/sha256.ts";
import { publicKeyOf } from "../src/lib/board/sign.ts";
import { witnessLog } from "../src/lib/board/witness.ts";
import { checkRound, refusals, settlementsByTask } from "../src/lib/board/practice.ts";

const out = process.argv[2];
if (!out) {
  console.error("usage: node --experimental-strip-types scripts/practice-rehearsal.mjs <out-dir>");
  process.exit(2);
}

const PINNED = "r001|ledger|v1";
const TRANSCRIPT =
  "Computed SHA-256 over the pinned bytes with no trailing newline. The digest matches the manifest.";
const DEFECT = "A trailing newline is a different input and is excluded from credit.";
const names = {
  author: "Sim Author",
  worker: "Sim Worker",
  north: "Sim North",
  south: "Sim South",
};

const secrets = { house: newSecret() };
for (const key of Object.keys(names)) secrets[key] = newSecret();
const houseKey = publicKeyOf(secrets.house);
const ids = { house: HOUSE_ID };
for (const key of Object.keys(names)) ids[key] = principalId(publicKeyOf(secrets[key]));

/** One command on one copy. Refusals are recorded, as the board does. */
function step(state, label, cmd, record) {
  const result = apply(state.log, cmd, state.vault);
  record.push(`${result.ok ? "recorded" : "refused "}  ${label} — ${result.reason}`);
  return {
    log: result.log,
    vault: result.storeSecret
      ? { ...state.vault, [result.storeSecret.id]: result.storeSecret.secret }
      : state.vault,
  };
}

// Main round: initialize, publish, claim, submit, verify, settle, attempt a duplicate.
const record = [];
let s = { log: [genesisEntry(secrets.house)], vault: { [HOUSE_ID]: secrets.house } };
for (const key of Object.keys(names)) {
  s = step(
    s,
    `${names[key]} takes a seat`,
    { type: "REGISTER", name: names[key], kind: "human", secret: secrets[key] },
    record,
  );
}
s = step(
  s,
  "House grants 20 to Sim Worker",
  { type: "MINT", actorId: ids.house, toId: ids.worker, amount: 20 },
  record,
);
s = step(
  s,
  "Sim Author posts R001",
  {
    type: "POST",
    actorId: ids.author,
    title: "R001 pinned digest",
    pinnedInput: PINNED,
    knownDefects: DEFECT,
    bounty: 20,
  },
  record,
);
const taskId = fold(s.log).tasks[0].id;
s = step(s, "Sim Worker reserves 20", { type: "FUND", actorId: ids.worker, taskId }, record);
s = step(s, "Sim Worker claims", { type: "CLAIM", actorId: ids.worker, taskId }, record);
s = step(
  s,
  "Sim Worker files evidence",
  {
    type: "SUBMIT",
    actorId: ids.worker,
    taskId,
    transcript: TRANSCRIPT,
    manifestHash: sha256(PINNED),
  },
  record,
);
const submitted = s;
s = step(
  s,
  "Sim North votes PASS",
  { type: "VERDICT", actorId: ids.north, taskId, vote: "PASS" },
  record,
);
s = step(
  s,
  "Sim South votes PASS",
  { type: "VERDICT", actorId: ids.south, taskId, vote: "PASS" },
  record,
);
s = step(
  s,
  "Sim North attempts a second vote after settlement",
  { type: "VERDICT", actorId: ids.north, taskId, vote: "PASS" },
  record,
);
const mainStatus = fold(s.log).tasks[0].status;

const witnessSecret = newSecret();
const witnessKey = publicKeyOf(witnessSecret);
const at = new Date().toISOString();
const signed = witnessLog(s.log, [], witnessSecret, houseKey, at);
if (!signed.ok) {
  console.error(`the witness refused the main log: ${signed.reason}`);
  process.exit(1);
}
const checkpoint = signed.checkpoint;
const copyA = JSON.parse(JSON.stringify(s.log));
const copyB = structuredClone(s.log);
const main = checkRound({ copies: [copyA, copyB], houseKey, checkpoint, witnessKey });

// Adversarial 1: the house locks out one of the two verifiers before they vote.
function stall() {
  const rec = [];
  let t = submitted;
  t = step(
    t,
    "House locks out Sim South before voting",
    { type: "REVOKE", actorId: ids.house, targetId: ids.south },
    rec,
  );
  t = step(
    t,
    "Sim North votes PASS",
    { type: "VERDICT", actorId: ids.north, taskId, vote: "PASS" },
    rec,
  );
  t = step(
    t,
    "Sim South tries to vote",
    { type: "VERDICT", actorId: ids.south, taskId, vote: "PASS" },
    rec,
  );
  const held = fold(t.log).tasks[0];
  const heldState = { status: held.status, escrow: held.escrow };
  const lateSecret = newSecret();
  const lateId = principalId(publicKeyOf(lateSecret));
  t = step(
    t,
    "Sim Late takes a seat",
    { type: "REGISTER", name: "Sim Late", kind: "human", secret: lateSecret },
    rec,
  );
  t = step(
    t,
    "Sim Late votes PASS",
    { type: "VERDICT", actorId: lateId, taskId, vote: "PASS" },
    rec,
  );
  return { rec, heldState, end: fold(t.log).tasks[0].status };
}

// Adversarial 2: a verifier is locked out after voting and returns as a new seat.
function replacement() {
  const rec = [];
  let t = submitted;
  t = step(
    t,
    "Sim North votes PASS",
    { type: "VERDICT", actorId: ids.north, taskId, vote: "PASS" },
    rec,
  );
  t = step(
    t,
    "House locks out Sim North after the vote",
    { type: "REVOKE", actorId: ids.house, targetId: ids.north },
    rec,
  );
  const againSecret = newSecret();
  const againId = principalId(publicKeyOf(againSecret));
  t = step(
    t,
    "Sim North takes a new seat as Sim North Two",
    { type: "REGISTER", name: "Sim North Two", kind: "human", secret: againSecret },
    rec,
  );
  t = step(
    t,
    "Sim North Two votes PASS",
    { type: "VERDICT", actorId: againId, taskId, vote: "PASS" },
    rec,
  );
  const task = fold(t.log).tasks[0];
  return {
    rec,
    status: task.status,
    passes: task.verdicts.filter((item) => item.vote === "PASS").length,
  };
}

// Adversarial 3: the house presents a cut copy, or a rewritten one, to the witness.
function conflict() {
  const cut = s.log.slice(0, -1);
  const alt = apply(
    cut,
    { type: "MINT", actorId: ids.house, toId: ids.author, amount: 1 },
    s.vault,
  );
  return {
    cut,
    rewritten: alt.log,
    cutOutcome: witnessLog(cut, [checkpoint], witnessSecret, houseKey, at),
    rewrittenOutcome: witnessLog(alt.log, [checkpoint], witnessSecret, houseKey, at),
  };
}

const stalled = stall();
const doubled = replacement();
const forked = conflict();

mkdirSync(out, { recursive: true });
writeFileSync(join(out, "copy-a.json"), JSON.stringify(copyA, null, 2));
writeFileSync(join(out, "copy-b.json"), JSON.stringify(copyB, null, 2));
writeFileSync(join(out, "cut.json"), JSON.stringify(forked.cut, null, 2));
writeFileSync(join(out, "rewritten.json"), JSON.stringify(forked.rewritten, null, 2));
writeFileSync(join(out, "checkpoint.json"), JSON.stringify(checkpoint, null, 2));
writeFileSync(join(out, "house-key.txt"), `${houseKey}\n`);
writeFileSync(join(out, "witness-key.txt"), `${witnessKey}\n`);

const show = (title, lines) => {
  console.log(`\n## ${title}`);
  for (const line of lines) console.log(`   ${line}`);
};
console.log("REHEARSAL — simulated participants, not the practice round");
show("Main round R001", record);
console.log(
  `   final status: ${mainStatus}; settlements per task: ${JSON.stringify(settlementsByTask(s.log))}`,
);
show("Round check (two copies and the witness checkpoint)", main.lines);
show("Adversarial 1: house locks out one verifier before they vote", stalled.rec);
console.log(
  `   held after lockouts: status ${stalled.heldState.status}, escrow ${stalled.heldState.escrow}`,
);
console.log(`   after a new verifier joins: status ${stalled.end}`);
show("Adversarial 2: a locked-out verifier returns as a new seat", doubled.rec);
console.log(
  `   final status: ${doubled.status}, PASS votes counted: ${doubled.passes}, from one person`,
);
show("Adversarial 3: the witness is given a cut copy and a rewritten copy", [
  `cut copy: ${forked.cutOutcome.ok ? "signed" : `refused — ${forked.cutOutcome.reason}`}`,
  `rewritten copy: ${forked.rewrittenOutcome.ok ? "signed" : `refused — ${forked.rewrittenOutcome.reason}`}`,
]);
show("Refusals on the record (main log)", refusals(s.log));
process.exit(main.ok && mainStatus === "PAID" ? 0 : 1);
