import { sha256 } from "./sha256.ts";
import { publicKeyOf, signText, verifyText } from "./sign.ts";

export const HOUSE_ID = "op-house";
/** Actor on a refusal that no registered key could sign. It can never change state. */
export const UNSIGNED_ID = "unsigned";
export const REASON_MIN = 10;
export const REASON_MAX = 240;

export const CRITERIA =
  "PASS only if the worker manifest equals SHA-256 of the pinned input, the raw-log hash equals SHA-256 of the transcript, and two verifiers who are not the author, the payer, the worker, or the house operator agree. A fail on evidence that recomputes must give a written reason. Known defects are excluded from credit. A mismatch is not a pass.";

export type Vote = "PASS" | "FAIL" | "INCONCLUSIVE";
export type TaskStatus =
  "OPEN" | "FUNDED" | "CLAIMED" | "SUBMITTED" | "SPLIT" | "PAID" | "REFUNDED";
export type EntryBody = Record<string, string | number>;
export type Vault = Record<string, string>;

export type LogEntry = {
  seq: number;
  prev: string;
  kind: string;
  actorId: string;
  at: string;
  sig: string;
  body: EntryBody;
  hash: string;
};

export type Principal = {
  id: string;
  name: string;
  kind: "house" | "human" | "agent";
  publicKey: string;
  fingerprint: string;
  revoked: boolean;
};

export type Verdict = {
  verifierId: string;
  vote: Vote;
  seq: number;
  reason: string | null;
  /** True once the verifier is revoked before settlement: kept on record, not counted. */
  dropped: boolean;
};

export type Task = {
  id: string;
  title: string;
  authorId: string;
  pinnedInput: string;
  knownDefects: string;
  criteria: string;
  committedDigest: string;
  bounty: number;
  escrow: number;
  funderId: string | null;
  status: TaskStatus;
  claimerId: string | null;
  manifestHash: string | null;
  rawLogHash: string | null;
  transcript: string | null;
  verdicts: Verdict[];
  settlementSeq: number | null;
};

export type Chain = { ok: true } | { ok: false; at: number; reason: string };

export type BoardState = {
  principals: Principal[];
  balances: Record<string, number>;
  tasks: Task[];
  chain: Chain;
};

export type Command =
  | { type: "REGISTER"; name: string; kind: "human" | "agent"; secret: string; at?: string }
  | { type: "MINT"; actorId: string; toId: string; amount: number; at?: string }
  | {
      type: "POST";
      actorId: string;
      title: string;
      pinnedInput: string;
      knownDefects: string;
      bounty: number;
      at?: string;
    }
  | { type: "FUND"; actorId: string; taskId: string; at?: string }
  | { type: "CLAIM"; actorId: string; taskId: string; at?: string }
  | {
      type: "SUBMIT";
      actorId: string;
      taskId: string;
      transcript: string;
      manifestHash: string;
      at?: string;
    }
  | { type: "VERDICT"; actorId: string; taskId: string; vote: Vote; reason?: string; at?: string }
  | { type: "REVOKE"; actorId: string; targetId: string; at?: string };

export type ApplyResult = {
  ok: boolean;
  reason: string;
  log: LogEntry[];
  state: BoardState;
  storeSecret: { id: string; secret: string } | null;
};

type Decision = { ok: true; reason: string; body: EntryBody } | { ok: false; reason: string };

/** A command as the public log can show it: a registration carries its public key, not its secret. */
type Act =
  | Exclude<Command, { type: "REGISTER" }>
  | { type: "REGISTER"; name: string; kind: "human" | "agent"; publicKey: string };

export function principalId(publicKey: string): string {
  return `p-${sha256(publicKey).slice(0, 16)}`;
}

export function fingerprint(publicKey: string): string {
  return sha256(publicKey).slice(0, 16);
}

/**
 * One encoding per body. JSON quotes every key and value, so text that contains
 * a separator, or a number swapped for its string, cannot produce the same bytes
 * as a different body. The v1 `key=value` lines could, which let an edited entry
 * keep its hash.
 */
export function stableBody(body: EntryBody): string {
  return JSON.stringify(
    Object.keys(body)
      .sort()
      .map((key) => [key, body[key]]),
  );
}

function signedText(entry: Omit<LogEntry, "hash" | "sig">): string {
  return JSON.stringify([
    "sig-v3",
    entry.seq,
    entry.prev,
    entry.kind,
    entry.actorId,
    entry.at,
    stableBody(entry.body),
  ]);
}

export function entryHash(entry: Omit<LogEntry, "hash">): string {
  return sha256(JSON.stringify(["log-v3", signedText(entry), entry.sig]));
}

/** Build the next entry. A null secret leaves it unsigned, which only a refusal may be. */
export function seal(
  log: LogEntry[],
  kind: string,
  actorId: string,
  body: EntryBody,
  secret: string | null,
  at: string,
): LogEntry {
  const seq = log.length;
  const prev = seq === 0 ? "GENESIS" : log[seq - 1]!.hash;
  const partial = { seq, prev, kind, actorId, at, body };
  const signed = { ...partial, sig: secret === null ? "" : signText(signedText(partial), secret) };
  return { ...signed, hash: entryHash(signed) };
}

function genesisBody(publicKey: string): EntryBody {
  return {
    id: HOUSE_ID,
    name: "House operator",
    kind: "house",
    publicKey,
    note: "house operator — labelled as house, cannot author, claim, or verify",
  };
}

export function genesisEntry(houseSecret: string, at = "2027-01-01T00:00:00.000Z"): LogEntry {
  const body = genesisBody(publicKeyOf(houseSecret));
  return seal([], "GENESIS", HOUSE_ID, body, houseSecret, at);
}

const checkedSignatures = new Map<string, boolean>();

/** The entry hash covers the text and the signature, so it is a safe cache key. */
function signatureHolds(entry: LogEntry, publicKey: string): boolean {
  const key = `${publicKey}:${entryHash(entry)}`;
  const known = checkedSignatures.get(key);
  if (known !== undefined) return known;
  const holds = verifyText(signedText(entry), entry.sig, publicKey);
  if (checkedSignatures.size >= 5000) checkedSignatures.clear();
  checkedSignatures.set(key, holds);
  return holds;
}

function broken(at: number, reason: string): Chain {
  return { ok: false, at, reason };
}

function wellFormed(entry: LogEntry): boolean {
  return (
    typeof entry === "object" &&
    entry !== null &&
    typeof entry.body === "object" &&
    entry.body !== null &&
    typeof entry.sig === "string"
  );
}

/** Read an accepted entry back as the act it claims to be, or null if it is not one. */
function actOf(entry: LogEntry): Act | null {
  const { body, actorId } = entry;
  const text = (key: string) => String(body[key]);
  const taskId = text("taskId");
  switch (entry.kind) {
    case "REGISTER":
      return {
        type: "REGISTER",
        name: text("name"),
        kind: text("kind") as "human" | "agent",
        publicKey: text("publicKey"),
      };
    case "MINT":
      return { type: "MINT", actorId, toId: text("toId"), amount: Number(body.amount) };
    case "POST":
      return {
        type: "POST",
        actorId,
        title: text("title"),
        pinnedInput: text("pinnedInput"),
        knownDefects: text("knownDefects"),
        bounty: Number(body.bounty),
      };
    case "FUND":
    case "CLAIM":
      return { type: entry.kind, actorId, taskId };
    case "SUBMIT":
      return {
        type: "SUBMIT",
        actorId,
        taskId,
        transcript: text("transcript"),
        manifestHash: text("manifestHash"),
      };
    case "VERDICT":
      return {
        type: "VERDICT",
        actorId,
        taskId,
        vote: text("vote") as Vote,
        reason: body.reason === undefined ? undefined : text("reason"),
      };
    case "REVOKE":
      return { type: "REVOKE", actorId, targetId: text("targetId") };
    default:
      return null;
  }
}

/**
 * Check one entry against everything before it: the hash link, the signature of
 * the key that acted, and the board's own rules. A valid signature on a
 * forbidden act is still a break.
 */
function auditEntry(state: BoardState, entry: LogEntry, seq: number, prev: string): Chain {
  if (!wellFormed(entry)) return broken(seq, "malformed entry");
  if (entry.seq !== seq) return broken(seq, "sequence gap");
  if (entry.prev !== prev) return broken(seq, "prev link broken");
  if (entryHash(entry) !== entry.hash) return broken(seq, "hash mismatch");

  if (seq === 0) {
    const publicKey = String(entry.body.publicKey);
    const genesis = entry.kind === "GENESIS" && entry.actorId === HOUSE_ID;
    if (!genesis || stableBody(entry.body) !== stableBody(genesisBody(publicKey))) {
      return broken(seq, "first entry is not a genesis");
    }
    if (!signatureHolds(entry, publicKey)) return broken(seq, "signature does not verify");
    return { ok: true };
  }

  if (entry.kind === "REJECT" && entry.actorId === UNSIGNED_ID) return { ok: true };
  const publicKey =
    entry.kind === "REGISTER"
      ? String(entry.body.publicKey)
      : state.principals.find((item) => item.id === entry.actorId)?.publicKey;
  if (!publicKey) return broken(seq, "signed by an unknown key");
  if (!signatureHolds(entry, publicKey)) return broken(seq, "signature does not verify");
  if (entry.kind === "REJECT") return { ok: true };

  const act = actOf(entry);
  if (!act) return broken(seq, "unknown kind of entry");
  if (actorOf(act) !== entry.actorId) return broken(seq, "key does not match its id");
  const ruling = judge(state, seq, act);
  if (!ruling.ok) return broken(seq, `breaks a rule: ${ruling.reason}`);
  if (stableBody(ruling.body) !== stableBody(entry.body)) {
    return broken(seq, "body is not what the rules produce");
  }
  return { ok: true };
}

export function tally(task: Task): { pass: number; fail: number; inconclusive: number } {
  const count = (vote: Vote) =>
    task.verdicts.filter((item) => item.vote === vote && !item.dropped).length;
  return { pass: count("PASS"), fail: count("FAIL"), inconclusive: count("INCONCLUSIVE") };
}

const isSettled = (task: Task) => task.status === "PAID" || task.status === "REFUNDED";

/** Apply one audited entry to the running state. */
function advance(state: BoardState, entry: LogEntry): void {
  const { principals, balances, tasks } = state;
  const body = entry.body;
  const task = tasks.find((item) => item.id === body.taskId);
  const credit = (id: string, amount: number) => {
    balances[id] = (balances[id] ?? 0) + amount;
  };

  if (entry.kind === "GENESIS" || entry.kind === "REGISTER") {
    const id = String(body.id);
    const publicKey = String(body.publicKey);
    principals.push({
      id,
      name: String(body.name),
      kind: body.kind as Principal["kind"],
      publicKey,
      fingerprint: fingerprint(publicKey),
      revoked: false,
    });
    balances[id] = 0;
  } else if (entry.kind === "MINT") {
    credit(String(body.toId), Number(body.amount));
  } else if (entry.kind === "POST") {
    tasks.push({
      id: String(body.taskId),
      title: String(body.title),
      authorId: String(body.authorId),
      pinnedInput: String(body.pinnedInput),
      knownDefects: String(body.knownDefects),
      criteria: String(body.criteria),
      committedDigest: String(body.committedDigest),
      bounty: Number(body.bounty),
      escrow: 0,
      funderId: null,
      status: "OPEN",
      claimerId: null,
      manifestHash: null,
      rawLogHash: null,
      transcript: null,
      verdicts: [],
      settlementSeq: null,
    });
  } else if (entry.kind === "FUND" && task) {
    credit(entry.actorId, -task.bounty);
    task.escrow = task.bounty;
    task.funderId = entry.actorId;
    task.status = "FUNDED";
  } else if (entry.kind === "CLAIM" && task) {
    task.claimerId = entry.actorId;
    task.status = "CLAIMED";
  } else if (entry.kind === "SUBMIT" && task) {
    task.manifestHash = String(body.manifestHash);
    task.rawLogHash = String(body.rawLogHash);
    task.transcript = String(body.transcript);
    task.status = "SUBMITTED";
  } else if (entry.kind === "VERDICT" && task) {
    task.verdicts.push({
      verifierId: entry.actorId,
      vote: body.vote as Vote,
      seq: entry.seq,
      reason: body.reason === undefined ? null : String(body.reason),
      dropped: false,
    });
    if (body.settlement === "PAID" || body.settlement === "REFUNDED") {
      credit(String(body.toId), task.escrow);
      task.escrow = 0;
      task.status = body.settlement;
      task.settlementSeq = entry.seq;
    } else {
      task.status = openStatus(task);
    }
  } else if (entry.kind === "REVOKE") {
    const principal = principals.find((item) => item.id === body.targetId);
    if (principal) principal.revoked = true;
    for (const item of tasks) {
      if (isSettled(item)) continue;
      if (item.status === "CLAIMED" && item.claimerId === body.targetId) {
        item.claimerId = null;
        item.status = "FUNDED";
      }
      for (const verdict of item.verdicts) {
        if (verdict.verifierId === body.targetId) verdict.dropped = true;
      }
      if (item.status === "SPLIT") item.status = openStatus(item);
    }
  }
}

function openStatus(task: Task): TaskStatus {
  const { pass, fail } = tally(task);
  return pass >= 1 && fail >= 1 ? "SPLIT" : "SUBMITTED";
}

/** State from the entries that check out. It stops at the first break. */
export function fold(log: LogEntry[]): BoardState {
  const state: BoardState = { principals: [], balances: {}, tasks: [], chain: { ok: true } };
  let prev = "GENESIS";
  for (const [seq, entry] of log.entries()) {
    state.chain = auditEntry(state, entry, seq, prev);
    if (!state.chain.ok) break;
    advance(state, entry);
    prev = entry.hash;
  }
  return state;
}

/**
 * Audit a whole log. Pass the house public key you already trust: without it, a
 * log rebuilt from scratch under another house key is only self-consistent.
 */
export function verifyChain(log: LogEntry[], houseKey?: string): Chain {
  if (log.length === 0) return broken(0, "log is empty");
  const { chain, principals } = fold(log);
  if (houseKey !== undefined && principals[0]?.publicKey !== houseKey) {
    return broken(0, "not the expected house key");
  }
  return chain;
}

function actorOf(act: Act): string {
  return act.type === "REGISTER" ? principalId(act.publicKey) : act.actorId;
}

function taskRef(cmd: Command): string | null {
  switch (cmd.type) {
    case "FUND":
    case "CLAIM":
    case "SUBMIT":
    case "VERDICT":
      return cmd.taskId;
    default:
      return null;
  }
}

function isSha256Hex(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value);
}

function mismatchReason(pinned: string, manifest: string): string | null {
  if (manifest === sha256(pinned)) return null;
  if (manifest === sha256(`${pinned}\n`)) {
    return "recompute mismatch is not a pass — a trailing newline is a known defect and is excluded from credit";
  }
  return "recompute mismatch is not a pass";
}

function fail(reason: string): Decision {
  return { ok: false, reason };
}

/** The board's rules, from public facts only, so anyone can replay them. */
function judge(state: BoardState, seq: number, cmd: Act): Decision {
  const actorId = actorOf(cmd);
  const known = (id: string) => state.principals.some((item) => item.id === id);
  const revoked = (id: string) => state.principals.find((item) => item.id === id)?.revoked ?? false;
  const taskOf = (id: string) => state.tasks.find((item) => item.id === id) ?? null;

  if (cmd.type !== "REGISTER") {
    if (!known(actorId)) return fail("unknown key");
    if (revoked(actorId)) return fail("revoked key is locked out");
  }

  switch (cmd.type) {
    case "REGISTER": {
      const name = cmd.name.trim();
      if (name.length < 2 || name.length > 32) return fail("name must be 2–32 characters");
      if (!/^[A-Za-z0-9 .'-]+$/.test(name)) return fail("name uses letters, numbers, and spaces");
      if (cmd.kind !== "human" && cmd.kind !== "agent") return fail("kind must be human or agent");
      if (
        known(actorId) ||
        state.principals.some((item) => item.name.toLowerCase() === name.toLowerCase())
      ) {
        return fail("that key is already registered");
      }
      return {
        ok: true,
        reason: "key registered — the secret stays in the local vault",
        body: { id: actorId, name, kind: cmd.kind, publicKey: cmd.publicKey },
      };
    }
    case "MINT": {
      if (actorId !== HOUSE_ID) return fail("only the house operator mints test credit");
      if (!known(cmd.toId)) return fail("unknown key");
      if (revoked(cmd.toId)) return fail("revoked key is locked out");
      if (!Number.isInteger(cmd.amount) || cmd.amount < 1 || cmd.amount > 100) {
        return fail("mint must be 1–100 test credit");
      }
      return {
        ok: true,
        reason: "test credit minted — not money",
        body: { toId: cmd.toId, amount: cmd.amount, instrument: "test-credit" },
      };
    }
    case "POST": {
      if (actorId === HOUSE_ID) return fail("house operator cannot claim, author, or verify");
      const title = cmd.title.trim();
      if (cmd.pinnedInput.length === 0) return fail("criteria required — pinned input is empty");
      if (cmd.knownDefects.trim().length === 0) {
        return fail("known defects must be disclosed, even if none");
      }
      if (title.length < 3 || title.length > 80) return fail("title required");
      if (cmd.pinnedInput.length > 200) return fail("pinned input exceeds sandbox cap");
      if (cmd.knownDefects.trim().length > 240) return fail("known defects exceed sandbox cap");
      if (!Number.isInteger(cmd.bounty) || cmd.bounty < 1 || cmd.bounty > 100) {
        return fail("bounty must be 1–100 test credit");
      }
      return {
        ok: true,
        reason: "task posted — unfunded, so it cannot be claimed yet",
        body: {
          taskId: `t-${seq}`,
          title,
          authorId: actorId,
          pinnedInput: cmd.pinnedInput,
          knownDefects: cmd.knownDefects.trim(),
          criteria: CRITERIA,
          committedDigest: sha256(cmd.pinnedInput),
          bounty: cmd.bounty,
        },
      };
    }
    case "FUND": {
      const task = taskOf(cmd.taskId);
      if (!task) return fail("no such task");
      if (task.status !== "OPEN") return fail("escrow already locked");
      if ((state.balances[actorId] ?? 0) < task.bounty)
        return fail("insufficient test credit to fund escrow");
      return {
        ok: true,
        reason: "escrow locked before work",
        body: { taskId: task.id, fromId: actorId, amount: task.bounty },
      };
    }
    case "CLAIM": {
      if (actorId === HOUSE_ID) return fail("house operator cannot claim, author, or verify");
      const task = taskOf(cmd.taskId);
      if (!task) return fail("no such task");
      if (task.status === "PAID" || task.status === "REFUNDED") return fail("already settled");
      if (task.status !== "FUNDED") {
        return fail(
          task.status === "OPEN"
            ? "escrow must be funded before claim"
            : "task is not open for claim",
        );
      }
      if (actorId === task.authorId) return fail("author cannot claim");
      return {
        ok: true,
        reason: "claim recorded",
        body: { taskId: task.id, claimerId: actorId },
      };
    }
    case "SUBMIT": {
      const task = taskOf(cmd.taskId);
      if (!task) return fail("no such task");
      if (task.status === "PAID" || task.status === "REFUNDED") return fail("already settled");
      if (actorId !== task.claimerId) return fail("not the claimant");
      if (task.status !== "CLAIMED") return fail("task is not awaiting evidence");
      if (cmd.transcript.trim().length === 0 || cmd.manifestHash.trim().length === 0) {
        return fail("evidence manifest and raw-log hash required — absence is not a pass");
      }
      if (cmd.transcript.length > 500) return fail("transcript exceeds sandbox cap");
      if (!isSha256Hex(cmd.manifestHash)) return fail("manifest hash must be a SHA-256 hex digest");
      return {
        ok: true,
        reason: "evidence package filed — not yet a verdict",
        body: {
          taskId: task.id,
          manifestHash: cmd.manifestHash,
          rawLogHash: sha256(cmd.transcript),
          transcript: cmd.transcript,
        },
      };
    }
    case "VERDICT": {
      if (actorId === HOUSE_ID) return fail("house operator cannot claim, author, or verify");
      const task = taskOf(cmd.taskId);
      if (!task) return fail("no such task");
      if (task.status === "PAID" || task.status === "REFUNDED") return fail("already settled");
      if (task.status !== "SUBMITTED" && task.status !== "SPLIT") {
        return fail(
          cmd.vote === "PASS" ? "absence is not a pass" : "no evidence package on the record",
        );
      }
      if (actorId === task.authorId || actorId === task.claimerId) {
        return fail("verifier must not be author, worker, or operator");
      }
      if (actorId === task.funderId) return fail("verifier must not be the payer");
      if (task.verdicts.some((item) => item.verifierId === actorId))
        return fail("duplicate verifier");
      if (cmd.vote !== "PASS" && cmd.vote !== "FAIL" && cmd.vote !== "INCONCLUSIVE") {
        return fail("vote must be pass, fail, or inconclusive");
      }
      const mismatch = mismatchReason(task.pinnedInput, task.manifestHash ?? "");
      if (cmd.vote === "PASS") {
        if (mismatch) return fail(mismatch);
      }
      const why = cmd.vote === "FAIL" ? (cmd.reason ?? "").trim() : "";
      if (cmd.vote === "FAIL" && !mismatch && why.length < REASON_MIN) {
        return fail("evidence recomputes — a fail needs a written reason");
      }
      if (why.length > REASON_MAX) return fail("reason exceeds sandbox cap");
      const counted = tally(task);
      const pass = counted.pass + (cmd.vote === "PASS" ? 1 : 0);
      const failCount = counted.fail + (cmd.vote === "FAIL" ? 1 : 0);
      const inconclusive = counted.inconclusive + (cmd.vote === "INCONCLUSIVE" ? 1 : 0);
      let settlement = "";
      let reason = "verdict recorded";
      if (pass >= 2) {
        settlement = "PAID";
        reason = "escrow released exactly once";
      } else if (failCount >= 2) {
        settlement = "REFUNDED";
        reason = "escrow refunded exactly once";
      } else if (pass >= 1 && failCount >= 1) {
        reason = "split — waiting on a third verifier";
      }
      const body: EntryBody = {
        taskId: task.id,
        verifierId: actorId,
        vote: cmd.vote,
        pass,
        fail: failCount,
        inconclusive,
      };
      if (why) body.reason = why;
      if (settlement === "PAID" && task.claimerId) {
        body.settlement = "PAID";
        body.amount = task.bounty;
        body.toId = task.claimerId;
      } else if (settlement === "REFUNDED" && task.funderId) {
        body.settlement = "REFUNDED";
        body.amount = task.bounty;
        body.toId = task.funderId;
      }
      return {
        ok: true,
        reason,
        body,
      };
    }
    case "REVOKE": {
      if (actorId !== HOUSE_ID && actorId !== cmd.targetId) {
        return fail("only the house operator or the key itself can revoke");
      }
      const target = state.principals.find((item) => item.id === cmd.targetId);
      if (!target) return fail("unknown key");
      if (target.kind === "house")
        return fail("house operator is labelled, not deleted, in this sandbox");
      if (target.revoked) return fail("key already revoked");
      return {
        ok: true,
        reason: "key revoked — later acts lock out, open claims and unsettled votes are released",
        body: { targetId: target.id },
      };
    }
    default: {
      const never: never = cmd;
      return never;
    }
  }
}

type Ruling = Decision & { actorId: string; secret: string | null };

/** The rules plus the local vault: is there a key here that can sign this act? */
function adjudicate(state: BoardState, seq: number, cmd: Command, vault: Vault): Ruling {
  if (cmd.type === "REGISTER") {
    const publicKey = publicKeyOf(cmd.secret);
    const act: Act = { type: "REGISTER", name: cmd.name, kind: cmd.kind, publicKey };
    const actorId = principalId(publicKey);
    if (cmd.secret.length < 16)
      return { ...fail("prototype secret too short"), actorId, secret: null };
    return { ...judge(state, seq, act), actorId, secret: cmd.secret };
  }
  const { actorId } = cmd;
  const secret = Object.hasOwn(vault, actorId) ? vault[actorId]! : null;
  if (!secret) return { ...fail("no local prototype key for this seat"), actorId, secret: null };
  const seat = state.principals.find((item) => item.id === actorId);
  if (seat && seat.publicKey !== publicKeyOf(secret)) {
    return { ...fail("local key does not match this seat"), actorId, secret: null };
  }
  return { ...judge(state, seq, cmd), actorId, secret };
}

const brokenReason = (at: number) => `log is broken at seq ${at} — nothing can be added to it`;

export function preview(
  log: LogEntry[],
  cmd: Command,
  vault: Vault,
): { ok: boolean; reason: string } {
  const state = fold(log);
  if (!state.chain.ok) return { ok: false, reason: brokenReason(state.chain.at) };
  const { ok, reason } = adjudicate(state, log.length, cmd, vault);
  return { ok, reason };
}

export function apply(log: LogEntry[], cmd: Command, vault: Vault): ApplyResult {
  const state = fold(log);
  if (!state.chain.ok) {
    return { ok: false, reason: brokenReason(state.chain.at), log, state, storeSecret: null };
  }
  const ruling = adjudicate(state, log.length, cmd, vault);
  const { actorId, secret, reason } = ruling;
  const at = cmd.at ?? new Date().toISOString();
  let entry: LogEntry;
  if (ruling.ok) {
    entry = seal(log, cmd.type, actorId, ruling.body, secret, at);
  } else {
    const body: EntryBody = { attempt: cmd.type, reason };
    const ref = taskRef(cmd);
    if (ref) body.taskId = ref;
    const canSign = secret !== null && state.principals.some((item) => item.id === actorId);
    if (!canSign) body.claimedId = actorId;
    entry = seal(log, "REJECT", canSign ? actorId : UNSIGNED_ID, body, canSign ? secret : null, at);
  }
  const next = [...log, entry];
  const storeSecret =
    ruling.ok && cmd.type === "REGISTER" ? { id: actorId, secret: cmd.secret } : null;
  return { ok: ruling.ok, reason, log: next, state: fold(next), storeSecret };
}

/** How many of a seat's receipts verify under the public key of this secret. */
export function confirmSeat(
  log: LogEntry[],
  id: string,
  secret: string,
): { ok: number; bad: number } {
  const publicKey = publicKeyOf(secret);
  const own = log.filter((entry) => entry.actorId === id);
  const ok = own.filter((entry) => signatureHolds(entry, publicKey)).length;
  return { ok, bad: own.length - ok };
}

export function secretLeak(log: LogEntry[], secrets: string[]): string[] {
  const blob = JSON.stringify(log);
  return secrets.filter((secret) => secret.length > 8 && blob.includes(secret));
}

export function tamperCopy(log: LogEntry[]): LogEntry[] {
  const copy = structuredClone(log);
  const target = copy[Math.min(3, copy.length - 1)];
  if (!target) return copy;
  const key = Object.keys(target.body)[0];
  if (!key) return copy;
  const value = target.body[key];
  target.body[key] = typeof value === "number" ? value + 1 : `${String(value)}·`;
  return copy;
}

export function roster(
  task: Task,
  principals: Principal[],
): {
  id: string;
  name: string;
  revoked: boolean;
  vote: Vote | "NOT_RUN";
  dropped: boolean;
  reason: string | null;
}[] {
  return principals
    .filter(
      (item) =>
        item.kind !== "house" &&
        item.id !== task.authorId &&
        item.id !== task.claimerId &&
        item.id !== task.funderId,
    )
    .map((item) => {
      const verdict = task.verdicts.find((entry) => entry.verifierId === item.id);
      return {
        id: item.id,
        name: item.name,
        revoked: item.revoked,
        vote: verdict?.vote ?? "NOT_RUN",
        dropped: verdict?.dropped ?? false,
        reason: verdict?.reason ?? null,
      };
    });
}
