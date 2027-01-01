import assert from "node:assert/strict";
import { createHash, createPublicKey, verify as verifyBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { DEFECTS, FAIL_REASON, HOUSE_PUBLIC_KEY, IDS, NAMES, PIN, SECRETS, STAGES, TITLE } from "./demo.ts";
import * as engine from "./engine.ts";
import {
  apply,
  confirmSeat,
  entryHash,
  genesisEntry,
  preview,
  seal,
  fingerprint,
  fold,
  secretLeak,
  tamperCopy,
  verifyChain,
  roster,
  tally,
  HOUSE_ID,
  type Command,
  type LogEntry,
  type Vault,
} from "./engine.ts";
import { sha256 } from "./sha256.ts";
import { publicKeyOf, signText, verifyText } from "./sign.ts";

const stage = (id: string) => {
  const found = STAGES.find((item) => item.id === id);
  if (!found) throw new Error(`missing stage ${id}`);
  return found;
};

/** Apply commands in order; every one of them has to be accepted. */
const play = (from: { log: LogEntry[]; vault: Vault }, cmds: Command[]) => {
  let log = from.log;
  for (const cmd of cmds) {
    const result = apply(log, cmd, from.vault);
    assert.equal(result.ok, true, `${cmd.type}: ${result.reason}`);
    log = result.log;
  }
  return { log, vault: from.vault };
};

const TASK = fold(stage("settled").log).tasks[0]!.id;

/** The opened task, funded by North instead of the author, worked and filed. */
const paidForByNorth = () =>
  play(stage("escrow"), [
    { type: "MINT", actorId: HOUSE_ID, toId: IDS.north, amount: 20 },
    { type: "FUND", actorId: IDS.north, taskId: TASK },
    { type: "CLAIM", actorId: IDS.worker, taskId: TASK },
    { type: "SUBMIT", actorId: IDS.worker, taskId: TASK, transcript: "ran it", manifestHash: sha256(PIN) },
  ]);

const AT = "2027-01-01T00:01:00.000Z";

/** Add an entry the engine would refuse, properly hashed and signed by the given secret. */
const forge = (log: LogEntry[], kind: string, actorId: string, body: LogEntry["body"], secret: string | null) => [
  ...log,
  seal(log, kind, actorId, body, secret, AT),
];

const breaksWith = (log: LogEntry[], at: number, reason: string) =>
  assert.deepEqual(verifyChain(log), { ok: false, at, reason });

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

  it("keeps the payer out of the verifier seat", () => {
    const filed = paidForByNorth();
    const before = fold(filed.log);
    assert.equal(before.tasks[0]!.funderId, IDS.north);
    for (const vote of ["PASS", "FAIL", "INCONCLUSIVE"] as const) {
      const refused = apply(filed.log, { type: "VERDICT", actorId: IDS.north, taskId: TASK, vote, reason: FAIL_REASON }, filed.vault);
      assert.equal(refused.reason, "verifier must not be the payer");
      assert.equal(refused.state.tasks[0]!.escrow, 20);
    }
    const seats = roster(before.tasks[0]!, before.principals).map((item) => item.id);
    assert.deepEqual(seats, [IDS.south]);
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
    assert.equal(blob.includes(fingerprint(publicKeyOf(SECRETS.author))), true);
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

describe("log encoding", () => {
  const edited = (from: LogEntry[], seq: number, body: LogEntry["body"]) =>
    from.map((entry) => (entry.seq === seq ? { ...entry, body } : entry));

  it("M4 ambiguous encoding is killed because an erased settlement breaks the chain", () => {
    const { log } = stage("settled");
    const last = log[log.length - 1]!;
    assert.equal(last.body.settlement, "PAID");
    const keys = Object.keys(last.body).sort();
    const merged = keys.map((key, i) => `${i ? `${key}=` : ""}${last.body[key]}`).join("\n");
    const copy = edited(log, last.seq, { [keys[0]!]: merged });
    assert.notEqual(fold(copy).tasks[0]!.status, "PAID");
    assert.deepEqual(verifyChain(copy), { ok: false, at: last.seq, reason: "hash mismatch" });
  });

  it("tells a number from its string and a line from a field", () => {
    const { log } = stage("settled");
    const mint = log.find((entry) => entry.kind === "MINT")!;
    assert.equal(verifyChain(edited(log, mint.seq, { ...mint.body, amount: "40" })).ok, false);

    const claimed = stage("absence");
    const filed = play(claimed, [
      { type: "SUBMIT", actorId: IDS.worker, taskId: TASK, transcript: "line one\nzz=line two", manifestHash: sha256(PIN) },
    ]);
    const entry = filed.log[filed.log.length - 1]!;
    assert.equal(verifyChain(filed.log).ok, true);
    const split = edited(filed.log, entry.seq, { ...entry.body, transcript: "line one", zz: "line two" });
    assert.equal(verifyChain(split).ok, false);
  });
});

describe("every refusal", () => {
  const post = (over: Partial<Extract<Command, { type: "POST" }>> = {}): Command => ({
    type: "POST",
    actorId: IDS.author,
    title: TITLE,
    pinnedInput: PIN,
    knownDefects: DEFECTS,
    bounty: 20,
    ...over,
  });
  const register = (over: Partial<Extract<Command, { type: "REGISTER" }>> = {}): Command => ({
    type: "REGISTER",
    name: "Verifier West",
    kind: "human",
    secret: "a-secret-of-enough-length",
    ...over,
  });
  const mint = (over: Partial<Extract<Command, { type: "MINT" }>> = {}): Command => ({
    type: "MINT",
    actorId: HOUSE_ID,
    toId: IDS.author,
    amount: 20,
    ...over,
  });
  const submit = (over: Partial<Extract<Command, { type: "SUBMIT" }>> = {}): Command => ({
    type: "SUBMIT",
    actorId: IDS.worker,
    taskId: TASK,
    transcript: "ran it",
    manifestHash: sha256(PIN),
    ...over,
  });
  const fund = (actorId: string, taskId = TASK): Command => ({ type: "FUND", actorId, taskId });
  const claim = (actorId: string, taskId = TASK): Command => ({ type: "CLAIM", actorId, taskId });
  const verdict = (actorId: string, vote: "PASS" | "FAIL", taskId = TASK): Command => ({
    type: "VERDICT",
    actorId,
    taskId,
    vote,
  });
  const revoke = (actorId: string, targetId: string): Command => ({ type: "REVOKE", actorId, targetId });
  const HOUSE_REFUSAL = "house operator cannot claim, author, or verify";
  const ghost = () => {
    const { log, vault } = stage("criteria");
    return { log, vault: { ...vault, "p-ghost": "a-key-nobody-registered" } };
  };

  const rows: [string, { log: LogEntry[]; vault: Vault }, Command, string][] = [
    ["seat without a key", stage("criteria"), post({ actorId: "p-nobody" }), "no local prototype key for this seat"],
    ["key never registered", ghost(), post({ actorId: "p-ghost" }), "unknown key"],

    ["short name", stage("criteria"), register({ name: "x" }), "name must be 2–32 characters"],
    ["long name", stage("criteria"), register({ name: "x".repeat(33) }), "name must be 2–32 characters"],
    ["name symbols", stage("criteria"), register({ name: "West <b>" }), "name uses letters, numbers, and spaces"],
    ["short secret", stage("criteria"), register({ secret: "x".repeat(15) }), "prototype secret too short"],
    ["house kind", stage("criteria"), register({ kind: "house" as "human" }), "kind must be human or agent"],
    ["taken name", stage("criteria"), register({ name: NAMES.north.toUpperCase() }), "that key is already registered"],

    ["mint by a seat", stage("criteria"), mint({ actorId: IDS.author }), "only the house operator mints test credit"],
    ["mint to nobody", stage("criteria"), mint({ toId: "p-nobody" }), "unknown key"],
    ["mint to revoked", stage("lockout"), mint({ toId: IDS.worker }), "revoked key is locked out"],
    ["mint zero", stage("criteria"), mint({ amount: 0 }), "mint must be 1–100 test credit"],
    ["mint over cap", stage("criteria"), mint({ amount: 101 }), "mint must be 1–100 test credit"],
    ["mint a fraction", stage("criteria"), mint({ amount: 1.5 }), "mint must be 1–100 test credit"],

    ["house posts", stage("criteria"), post({ actorId: HOUSE_ID }), HOUSE_REFUSAL],
    ["blank defects", stage("criteria"), post({ knownDefects: "  " }), "known defects must be disclosed, even if none"],
    ["short title", stage("criteria"), post({ title: "ab" }), "title required"],
    ["long title", stage("criteria"), post({ title: "x".repeat(81) }), "title required"],
    ["long pin", stage("criteria"), post({ pinnedInput: "x".repeat(201) }), "pinned input exceeds sandbox cap"],
    ["long defects", stage("criteria"), post({ knownDefects: "x".repeat(241) }), "known defects exceed sandbox cap"],
    ["bounty zero", stage("criteria"), post({ bounty: 0 }), "bounty must be 1–100 test credit"],
    ["bounty over cap", stage("criteria"), post({ bounty: 101 }), "bounty must be 1–100 test credit"],

    ["fund no task", stage("escrow"), fund(IDS.author, "t-none"), "no such task"],
    ["fund twice", stage("author"), fund(IDS.author), "escrow already locked"],
    ["fund without credit", stage("escrow"), fund(IDS.north), "insufficient test credit to fund escrow"],

    ["house claims", stage("author"), claim(HOUSE_ID), HOUSE_REFUSAL],
    ["claim no task", stage("author"), claim(IDS.worker, "t-none"), "no such task"],
    ["claim after settlement", stage("settled"), claim(IDS.worker), "already settled"],
    ["claim a claimed task", stage("absence"), claim(IDS.north), "task is not open for claim"],

    ["submit no task", stage("absence"), submit({ taskId: "t-none" }), "no such task"],
    ["submit after settlement", stage("settled"), submit(), "already settled"],
    ["submit by another seat", stage("absence"), submit({ actorId: IDS.north }), "not the claimant"],
    ["submit twice", stage("house"), submit(), "task is not awaiting evidence"],
    ["long transcript", stage("absence"), submit({ transcript: "x".repeat(501) }), "transcript exceeds sandbox cap"],
    ["bad digest", stage("absence"), submit({ manifestHash: "abc" }), "manifest hash must be a SHA-256 hex digest"],

    ["verdict no task", stage("house"), verdict(IDS.north, "PASS", "t-none"), "no such task"],
    ["pass before evidence", stage("absence"), verdict(IDS.north, "PASS"), "absence is not a pass"],
    ["fail before evidence", stage("absence"), verdict(IDS.north, "FAIL"), "no evidence package on the record"],
    ["author verifies", stage("house"), verdict(IDS.author, "PASS"), "verifier must not be author, worker, or operator"],
    ["worker verifies", stage("house"), verdict(IDS.worker, "PASS"), "verifier must not be author, worker, or operator"],
    ["payer verifies", paidForByNorth(), verdict(IDS.north, "FAIL"), "verifier must not be the payer"],
    ["fail without a reason", stage("house"), verdict(IDS.north, "FAIL"), "evidence recomputes — a fail needs a written reason"],
    ["fail with a blank reason", stage("house"), { ...verdict(IDS.north, "FAIL"), reason: " ".repeat(20) } as Command, "evidence recomputes — a fail needs a written reason"],
    ["fail with a long reason", stage("house"), { ...verdict(IDS.north, "FAIL"), reason: "x".repeat(241) } as Command, "reason exceeds sandbox cap"],
    ["vote of another kind", stage("house"), verdict(IDS.north, "MAYBE" as "PASS"), "vote must be pass, fail, or inconclusive"],
    ["wrong local key", { log: stage("house").log, vault: { ...stage("house").vault, [IDS.north]: SECRETS.south } }, verdict(IDS.north, "PASS"), "local key does not match this seat"],

    ["revoke another seat", stage("criteria"), revoke(IDS.north, IDS.south), "only the house operator or the key itself can revoke"],
    ["revoke nobody", stage("criteria"), revoke(HOUSE_ID, "p-nobody"), "unknown key"],
    ["revoke the house", stage("criteria"), revoke(HOUSE_ID, HOUSE_ID), "house operator is labelled, not deleted, in this sandbox"],
    ["revoke twice", stage("lockout"), revoke(HOUSE_ID, IDS.worker), "key already revoked"],
  ];

  for (const [label, from, cmd, reason] of rows) {
    it(`${label}: ${reason}`, () => {
      const before = fold(from.log);
      const result = apply(from.log, cmd, from.vault);
      assert.equal(result.reason, reason);
      assert.equal(result.ok, false);
      assert.equal(result.storeSecret, null);
      assert.equal(result.log.length, from.log.length + 1);
      assert.equal(result.log[result.log.length - 1]!.kind, "REJECT");
      assert.deepEqual(result.state, before);
    });
  }

  it("lets a key revoke itself and accepts the limits themselves", () => {
    const at = stage("criteria");
    play(at, [
      mint({ amount: 100 }),
      mint({ amount: 1 }),
      post({ title: "abc", pinnedInput: "x".repeat(200), knownDefects: "x".repeat(240), bounty: 100 }),
      register({ name: "x".repeat(32), secret: "x".repeat(16) }),
      revoke(IDS.north, IDS.north),
    ]);
  });
});

describe("revocation", () => {
  const revoke = (targetId: string): Command => ({ type: "REVOKE", actorId: HOUSE_ID, targetId });
  const pass = (actorId: string): Command => ({ type: "VERDICT", actorId, taskId: TASK, vote: "PASS" });

  it("M5 a revoked claimant releases the task", () => {
    const freed = play(stage("absence"), [revoke(IDS.worker)]);
    const task = fold(freed.log).tasks[0]!;
    assert.equal(task.status, "FUNDED");
    assert.equal(task.claimerId, null);
    assert.equal(task.escrow, 20);
    const done = play(freed, [
      { type: "CLAIM", actorId: IDS.north, taskId: TASK },
      { type: "SUBMIT", actorId: IDS.north, taskId: TASK, transcript: "ran it", manifestHash: sha256(PIN) },
    ]);
    assert.equal(fold(done.log).tasks[0]!.status, "SUBMITTED");
  });

  it("leaves a claim alone when some other key is revoked", () => {
    const task = fold(play(stage("absence"), [revoke(IDS.north)]).log).tasks[0]!;
    assert.equal(task.status, "CLAIMED");
    assert.equal(task.claimerId, IDS.worker);
  });

  it("M6 a vote stands after its verifier is locked out", () => {
    const locked = play(stage("duplicate"), [revoke(IDS.north)]);
    const open = fold(locked.log).tasks[0]!;
    assert.equal(open.status, "SUBMITTED");
    assert.deepEqual(tally(open), { pass: 1, fail: 0, inconclusive: 0 });
    const row = roster(open, fold(locked.log).principals).find((item) => item.id === IDS.north)!;
    assert.deepEqual([row.revoked, row.vote], [true, "PASS"]);
    const settled = fold(play(locked, [pass(IDS.south)]).log);
    assert.equal(settled.tasks[0]!.status, "PAID");
    assert.equal(settled.balances[IDS.worker], 20);
  });

  it("keeps a split a split, whichever side is locked out", () => {
    for (const id of [IDS.north, IDS.south]) {
      const task = fold(play(stage("split"), [revoke(id)]).log).tasks[0]!;
      assert.equal(task.status, "SPLIT");
      assert.deepEqual(tally(task), { pass: 1, fail: 1, inconclusive: 0 });
    }
  });

  it("keeps the vote of a verifier who locks their own key", () => {
    const own: Command = { type: "REVOKE", actorId: IDS.north, targetId: IDS.north };
    const settled = play(stage("duplicate"), [own, pass(IDS.south)]);
    assert.equal(fold(settled.log).tasks[0]!.status, "PAID");
  });

  it("gives a locked-out verifier no further vote", () => {
    const locked = play(stage("duplicate"), [revoke(IDS.south)]);
    const result = apply(locked.log, pass(IDS.south), locked.vault);
    assert.equal(result.reason, "revoked key is locked out");
    assert.deepEqual(tally(result.state.tasks[0]!), { pass: 1, fail: 0, inconclusive: 0 });
  });

  it("does not reopen a settled task", () => {
    const state = fold(play(stage("settled"), [revoke(IDS.north), revoke(IDS.worker)]).log);
    assert.equal(state.tasks[0]!.status, "PAID");
    assert.equal(state.balances[IDS.worker], 20);
  });
});

describe("written reasons", () => {
  it("keeps the reason on the record and lets a mismatch speak for itself", () => {
    const refunded = fold(stage("refund").log).tasks[0]!;
    assert.deepEqual(refunded.verdicts.map((item) => item.reason), [FAIL_REASON, FAIL_REASON]);
    play(stage("mismatch"), [{ type: "VERDICT", actorId: IDS.north, taskId: TASK, vote: "FAIL" }]);
  });
});

describe("signed log", () => {
  const settled = stage("settled").log;
  const end = settled.length;

  it("refuses a validly signed act that the rules forbid", () => {
    const body = { toId: IDS.worker, amount: 99, instrument: "test-credit" };
    const log = forge(settled, "MINT", IDS.worker, body, SECRETS.worker);
    breaksWith(log, end, "breaks a rule: only the house operator mints test credit");
    assert.equal(fold(log).balances[IDS.worker], 20);
  });

  it("refuses an act signed by someone else's key, or by none", () => {
    const body = { toId: IDS.worker, amount: 99, instrument: "test-credit" };
    breaksWith(forge(settled, "MINT", HOUSE_ID, body, SECRETS.worker), end, "signature does not verify");
    breaksWith(forge(settled, "MINT", HOUSE_ID, body, null), end, "signature does not verify");
    breaksWith(forge(settled, "REJECT", IDS.north, { attempt: "POST" }, null), end, "signature does not verify");
    breaksWith(forge(settled, "MINT", "p-nobody", body, SECRETS.worker), end, "signed by an unknown key");
  });

  it("refuses entries the board does not produce", () => {
    breaksWith(forge(settled, "GRANT", IDS.north, {}, SECRETS.north), end, "unknown kind of entry");
    const publicKey = publicKeyOf(SECRETS.east);
    const register = { id: IDS.east, name: NAMES.east, kind: "human", publicKey };
    breaksWith(forge(settled, "REGISTER", "p-other", register, SECRETS.east), end, "key does not match its id");
    const claimed = stage("absence").log;
    const submit = { taskId: TASK, transcript: "ran it", manifestHash: sha256(PIN), rawLogHash: sha256("other") };
    breaksWith(forge(claimed, "SUBMIT", IDS.worker, submit, SECRETS.worker), claimed.length, "body is not what the rules produce");
  });

  it("refuses a reordered, relinked, or malformed entry", () => {
    const last = settled[end - 1]!;
    breaksWith([...settled.slice(0, -1), { ...last, seq: 99 }], end - 1, "sequence gap");
    breaksWith([...settled.slice(0, -1), { ...last, prev: "x" }], end - 1, "prev link broken");
    breaksWith([...settled.slice(0, -1), null as unknown as LogEntry], end - 1, "malformed entry");
    const { body: _body, ...bare } = last;
    breaksWith([...settled.slice(0, -1), bare as LogEntry], end - 1, "malformed entry");
    const resigned = { ...last, at: "2030-01-01T00:00:00.000Z" };
    breaksWith([...settled.slice(0, -1), { ...resigned, hash: entryHash(resigned) }], end - 1, "signature does not verify");
  });

  it("pins the genesis and the house key", () => {
    assert.deepEqual(verifyChain(settled, HOUSE_PUBLIC_KEY), { ok: true });
    breaksWith([], 0, "log is empty");
    breaksWith(forge([], "MINT", HOUSE_ID, {}, SECRETS.north), 0, "first entry is not a genesis");
    const other = genesisEntry(SECRETS.north);
    assert.deepEqual(verifyChain([other], HOUSE_PUBLIC_KEY), { ok: false, at: 0, reason: "not the expected house key" });
    breaksWith(forge([], "GENESIS", HOUSE_ID, other.body, SECRETS.south), 0, "signature does not verify");
  });

  it("adds nothing to a broken log", () => {
    const log = forge(settled, "GRANT", IDS.north, {}, SECRETS.north);
    const cmd: Command = { type: "MINT", actorId: HOUSE_ID, toId: IDS.author, amount: 1 };
    const reason = `log is broken at seq ${end} — nothing can be added to it`;
    const result = apply(log, cmd, stage("settled").vault);
    assert.equal(result.reason, reason);
    assert.equal(result.log, log);
    assert.deepEqual(preview(log, cmd, stage("settled").vault), { ok: false, reason });
  });

  it("signs refusals with the seat's key and never blames a key that did not sign", () => {
    const { log, vault } = stage("author");
    const signed = apply(log, { type: "CLAIM", actorId: IDS.author, taskId: TASK }, vault).log.at(-1)!;
    assert.equal(signed.actorId, IDS.author);
    assert.notEqual(signed.sig, "");
    const unsigned = apply(log, { type: "CLAIM", actorId: IDS.author, taskId: TASK }, {});
    const entry = unsigned.log.at(-1)!;
    assert.equal(entry.actorId, "unsigned");
    assert.equal(entry.body.claimedId, IDS.author);
    assert.equal(unsigned.state.chain.ok, true);
  });

  it("produces signatures Node's own Ed25519 accepts", () => {
    const text = "é—🜂 one sequence";
    const key = createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(publicKeyOf(SECRETS.north), "hex").toString("base64url") },
      format: "jwk",
    });
    const sig = signText(text, SECRETS.north);
    assert.equal(verifyBytes(null, Buffer.from(text), key, Buffer.from(sig, "hex")), true);
    assert.equal(verifyText(text, sig, publicKeyOf(SECRETS.north)), true);
    assert.equal(verifyText(`${text}.`, sig, publicKeyOf(SECRETS.north)), false);
    assert.equal(verifyText(text, "zz", "not a key"), false);
  });
});

describe("sha256", () => {
  it("matches node crypto across padding boundaries and non-ASCII text", () => {
    for (let length = 0; length <= 200; length++) {
      for (const text of ["a".repeat(length), "é—🜂".repeat(length)]) {
        assert.equal(sha256(text), createHash("sha256").update(text).digest("hex"));
      }
    }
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
