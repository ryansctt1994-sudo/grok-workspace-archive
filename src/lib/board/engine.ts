import { sha256 } from "./sha256.ts";

export const HOUSE_ID = "op-house";
const UNSIGNED = "unsigned-rejection";

export const CRITERIA =
  "PASS only if the worker manifest equals SHA-256 of the pinned input, the raw-log hash equals SHA-256 of the transcript, and two verifiers who are not the author, the worker, or the house operator agree. Known defects are excluded from credit. A mismatch is not a pass.";

export type Vote = "PASS" | "FAIL" | "INCONCLUSIVE";
export type TaskStatus = "OPEN" | "FUNDED" | "CLAIMED" | "SUBMITTED" | "SPLIT" | "PAID" | "REFUNDED";
export type EntryBody = Record<string, string | number>;
export type Vault = Record<string, string>;

export type LogEntry = {
  seq: number;
  prev: string;
  kind: string;
  actorId: string;
  at: string;
  mac: string;
  body: EntryBody;
  hash: string;
};

export type Principal = {
  id: string;
  name: string;
  kind: "house" | "human" | "agent";
  fingerprint: string;
  revoked: boolean;
};

export type Verdict = { verifierId: string; vote: Vote; seq: number };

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

export type Chain =
  | { ok: true }
  | { ok: false; at: number; reason: string };

export type BoardState = {
  principals: Principal[];
  balances: Record<string, number>;
  tasks: Task[];
  chain: Chain;
};

export type Command =
  | { type: "REGISTER"; name: string; kind: "human" | "agent"; secret: string; at?: string }
  | { type: "MINT"; actorId: string; toId: string; amount: number; at?: string }
  | { type: "POST"; actorId: string; title: string; pinnedInput: string; knownDefects: string; bounty: number; at?: string }
  | { type: "FUND"; actorId: string; taskId: string; at?: string }
  | { type: "CLAIM"; actorId: string; taskId: string; at?: string }
  | { type: "SUBMIT"; actorId: string; taskId: string; transcript: string; manifestHash: string; at?: string }
  | { type: "VERDICT"; actorId: string; taskId: string; vote: Vote; at?: string }
  | { type: "REVOKE"; actorId: string; targetId: string; at?: string };

export type ApplyResult = {
  ok: boolean;
  reason: string;
  log: LogEntry[];
  state: BoardState;
  storeSecret: { id: string; secret: string } | null;
};

type Decision = {
  ok: boolean;
  reason: string;
  kind: string;
  actorId: string;
  body: EntryBody;
  secret: string;
  storeSecret: { id: string; secret: string } | null;
};

export function principalId(name: string, secret: string): string {
  return `p-${sha256(`${name.trim().toLowerCase()}\n${secret}`).slice(0, 8)}`;
}

export function fingerprint(secret: string): string {
  return sha256(secret).slice(0, 16);
}

export function stableBody(body: EntryBody): string {
  return Object.keys(body)
    .sort()
    .map((key) => `${key}=${String(body[key])}`)
    .join("\n");
}

export function entryMac(entry: Omit<LogEntry, "hash" | "mac">, secret: string): string {
  return sha256(
    ["mac-v1", secret, String(entry.seq), entry.prev, entry.kind, entry.actorId, entry.at, stableBody(entry.body)].join(
      "\n",
    ),
  );
}

export function entryHash(entry: Omit<LogEntry, "hash">): string {
  return sha256(
    ["log-v1", String(entry.seq), entry.prev, entry.kind, entry.actorId, entry.at, entry.mac, stableBody(entry.body)].join(
      "\n",
    ),
  );
}

function append(
  log: LogEntry[],
  kind: string,
  actorId: string,
  body: EntryBody,
  secret: string,
  at: string,
): LogEntry {
  const seq = log.length;
  const prev = seq === 0 ? "GENESIS" : log[seq - 1]!.hash;
  const partial = { seq, prev, kind, actorId, at, body };
  const mac = entryMac(partial, secret);
  const withMac = { ...partial, mac };
  return { ...withMac, hash: entryHash(withMac) };
}

export function genesisEntry(houseSecret: string): LogEntry {
  return append(
    [],
    "GENESIS",
    HOUSE_ID,
    {
      id: HOUSE_ID,
      name: "House operator",
      kind: "house",
      fingerprint: fingerprint(houseSecret),
      note: "same-operator sandbox — house is labelled house",
    },
    houseSecret,
    "2027-01-01T00:00:00.000Z",
  );
}

export function verifyChain(log: LogEntry[]): Chain {
  let prev = "GENESIS";
  for (let i = 0; i < log.length; i++) {
    const entry = log[i]!;
    if (entry.seq !== i) return { ok: false, at: i, reason: "sequence gap" };
    if (entry.prev !== prev) return { ok: false, at: i, reason: "prev link broken" };
    const { hash: _hash, ...rest } = entry;
    if (entryHash(rest) !== entry.hash) return { ok: false, at: i, reason: "hash mismatch" };
    prev = entry.hash;
  }
  return { ok: true };
}

export function fold(log: LogEntry[]): BoardState {
  const principals: Principal[] = [];
  const balances: Record<string, number> = {};
  const tasks: Task[] = [];

  for (const entry of log) {
    const body = entry.body;
    if (entry.kind === "GENESIS" || entry.kind === "REGISTER") {
      const id = String(body.id);
      const kind = body.kind === "house" || body.kind === "agent" ? body.kind : "human";
      principals.push({
        id,
        name: String(body.name),
        kind,
        fingerprint: String(body.fingerprint),
        revoked: false,
      });
      balances[id] = 0;
    } else if (entry.kind === "MINT") {
      const toId = String(body.toId);
      balances[toId] = (balances[toId] ?? 0) + Number(body.amount);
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
    } else if (entry.kind === "FUND") {
      const task = tasks.find((item) => item.id === String(body.taskId));
      const fromId = String(body.fromId);
      const amount = Number(body.amount);
      if (task) {
        balances[fromId] = (balances[fromId] ?? 0) - amount;
        task.escrow = amount;
        task.funderId = fromId;
        task.status = "FUNDED";
      }
    } else if (entry.kind === "CLAIM") {
      const task = tasks.find((item) => item.id === String(body.taskId));
      if (task) {
        task.claimerId = String(body.claimerId);
        task.status = "CLAIMED";
      }
    } else if (entry.kind === "SUBMIT") {
      const task = tasks.find((item) => item.id === String(body.taskId));
      if (task) {
        task.manifestHash = String(body.manifestHash);
        task.rawLogHash = String(body.rawLogHash);
        task.transcript = String(body.transcript);
        task.status = "SUBMITTED";
      }
    } else if (entry.kind === "VERDICT") {
      const task = tasks.find((item) => item.id === String(body.taskId));
      if (!task) continue;
      const vote = body.vote === "FAIL" || body.vote === "INCONCLUSIVE" ? body.vote : "PASS";
      task.verdicts.push({ verifierId: String(body.verifierId), vote, seq: entry.seq });
      if (task.status === "PAID" || task.status === "REFUNDED") continue;
      const pass = task.verdicts.filter((item) => item.vote === "PASS").length;
      const fail = task.verdicts.filter((item) => item.vote === "FAIL").length;
      if (pass >= 2 && task.escrow > 0 && task.claimerId) {
        balances[task.claimerId] = (balances[task.claimerId] ?? 0) + task.escrow;
        task.escrow = 0;
        task.status = "PAID";
        task.settlementSeq = entry.seq;
      } else if (fail >= 2 && task.escrow > 0 && task.funderId) {
        balances[task.funderId] = (balances[task.funderId] ?? 0) + task.escrow;
        task.escrow = 0;
        task.status = "REFUNDED";
        task.settlementSeq = entry.seq;
      } else if (pass >= 1 && fail >= 1) {
        task.status = "SPLIT";
      } else {
        task.status = "SUBMITTED";
      }
    } else if (entry.kind === "REVOKE") {
      const principal = principals.find((item) => item.id === String(body.targetId));
      if (principal) principal.revoked = true;
    }
  }

  return { principals, balances, tasks, chain: verifyChain(log) };
}

export function commandActor(cmd: Command): string {
  switch (cmd.type) {
    case "REGISTER":
      return principalId(cmd.name, cmd.secret);
    case "MINT":
    case "POST":
    case "FUND":
    case "CLAIM":
    case "SUBMIT":
    case "VERDICT":
    case "REVOKE":
      return cmd.actorId;
    default: {
      const never: never = cmd;
      return never;
    }
  }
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

function fail(reason: string, actorId: string): Decision {
  return { ok: false, reason, kind: "REJECT", actorId, body: {}, secret: "", storeSecret: null };
}

function adjudicate(log: LogEntry[], cmd: Command, vault: Vault): Decision {
  const state = fold(log);
  const actorId = commandActor(cmd);
  if (cmd.type !== "REGISTER" && !vault[actorId]) return fail("no local prototype key for this seat", actorId);

  const known = (id: string) => state.principals.some((item) => item.id === id);
  const revoked = (id: string) => state.principals.find((item) => item.id === id)?.revoked ?? false;
  const taskOf = (id: string) => state.tasks.find((item) => item.id === id) ?? null;

  if (cmd.type !== "REGISTER") {
    if (!known(actorId)) return fail("unknown key", actorId);
    if (revoked(actorId)) return fail("revoked key is locked out", actorId);
  }

  switch (cmd.type) {
    case "REGISTER": {
      const name = cmd.name.trim();
      if (name.length < 2 || name.length > 32) return fail("name must be 2–32 characters", actorId);
      if (!/^[A-Za-z0-9 .'-]+$/.test(name)) return fail("name uses letters, numbers, and spaces", actorId);
      if (cmd.secret.length < 16) return fail("prototype secret too short", actorId);
      if (cmd.kind !== "human" && cmd.kind !== "agent") return fail("kind must be human or agent", actorId);
      if (known(actorId) || state.principals.some((item) => item.name.toLowerCase() === name.toLowerCase())) {
        return fail("that key is already registered", actorId);
      }
      return {
        ok: true,
        reason: "key registered — the secret stays in the local vault",
        kind: "REGISTER",
        actorId,
        secret: cmd.secret,
        storeSecret: { id: actorId, secret: cmd.secret },
        body: { id: actorId, name, kind: cmd.kind, fingerprint: fingerprint(cmd.secret) },
      };
    }
    case "MINT": {
      if (actorId !== HOUSE_ID) return fail("only the house operator mints test credit", actorId);
      if (!known(cmd.toId)) return fail("unknown key", actorId);
      if (revoked(cmd.toId)) return fail("revoked key is locked out", actorId);
      if (!Number.isInteger(cmd.amount) || cmd.amount < 1 || cmd.amount > 100) {
        return fail("mint must be 1–100 test credit", actorId);
      }
      return {
        ok: true,
        reason: "test credit minted — not money",
        kind: "MINT",
        actorId,
        secret: vault[actorId] ?? "",
        storeSecret: null,
        body: { toId: cmd.toId, amount: cmd.amount, instrument: "test-credit" },
      };
    }
    case "POST": {
      if (actorId === HOUSE_ID) return fail("house operator cannot claim, author, or verify", actorId);
      const title = cmd.title.trim();
      if (cmd.pinnedInput.length === 0) return fail("criteria required — pinned input is empty", actorId);
      if (cmd.knownDefects.trim().length === 0) {
        return fail("known defects must be disclosed, even if none", actorId);
      }
      if (title.length < 3 || title.length > 80) return fail("title required", actorId);
      if (cmd.pinnedInput.length > 200) return fail("pinned input exceeds sandbox cap", actorId);
      if (cmd.knownDefects.trim().length > 240) return fail("known defects exceed sandbox cap", actorId);
      if (!Number.isInteger(cmd.bounty) || cmd.bounty < 1 || cmd.bounty > 100) {
        return fail("bounty must be 1–100 test credit", actorId);
      }
      return {
        ok: true,
        reason: "task posted — unfunded, so it cannot be claimed yet",
        kind: "POST",
        actorId,
        secret: vault[actorId] ?? "",
        storeSecret: null,
        body: {
          taskId: `t-${log.length}`,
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
      if (!task) return fail("no such task", actorId);
      if (task.status !== "OPEN") return fail("escrow already locked", actorId);
      if ((state.balances[actorId] ?? 0) < task.bounty) return fail("insufficient test credit to fund escrow", actorId);
      return {
        ok: true,
        reason: "escrow locked before work",
        kind: "FUND",
        actorId,
        secret: vault[actorId] ?? "",
        storeSecret: null,
        body: { taskId: task.id, fromId: actorId, amount: task.bounty },
      };
    }
    case "CLAIM": {
      if (actorId === HOUSE_ID) return fail("house operator cannot claim, author, or verify", actorId);
      const task = taskOf(cmd.taskId);
      if (!task) return fail("no such task", actorId);
      if (task.status === "PAID" || task.status === "REFUNDED") return fail("already settled", actorId);
      if (task.status !== "FUNDED") {
        return fail(task.status === "OPEN" ? "escrow must be funded before claim" : "task is not open for claim", actorId);
      }
      if (actorId === task.authorId) return fail("author cannot claim", actorId);
      return {
        ok: true,
        reason: "claim recorded",
        kind: "CLAIM",
        actorId,
        secret: vault[actorId] ?? "",
        storeSecret: null,
        body: { taskId: task.id, claimerId: actorId },
      };
    }
    case "SUBMIT": {
      const task = taskOf(cmd.taskId);
      if (!task) return fail("no such task", actorId);
      if (task.status === "PAID" || task.status === "REFUNDED") return fail("already settled", actorId);
      if (actorId !== task.claimerId) return fail("not the claimant", actorId);
      if (task.status !== "CLAIMED") return fail("task is not awaiting evidence", actorId);
      if (cmd.transcript.trim().length === 0 || cmd.manifestHash.trim().length === 0) {
        return fail("evidence manifest and raw-log hash required — absence is not a pass", actorId);
      }
      if (cmd.transcript.length > 500) return fail("transcript exceeds sandbox cap", actorId);
      if (!isSha256Hex(cmd.manifestHash)) return fail("manifest hash must be a SHA-256 hex digest", actorId);
      return {
        ok: true,
        reason: "evidence package filed — not yet a verdict",
        kind: "SUBMIT",
        actorId,
        secret: vault[actorId] ?? "",
        storeSecret: null,
        body: {
          taskId: task.id,
          manifestHash: cmd.manifestHash,
          rawLogHash: sha256(cmd.transcript),
          transcript: cmd.transcript,
        },
      };
    }
    case "VERDICT": {
      if (actorId === HOUSE_ID) return fail("house operator cannot claim, author, or verify", actorId);
      const task = taskOf(cmd.taskId);
      if (!task) return fail("no such task", actorId);
      if (task.status === "PAID" || task.status === "REFUNDED") return fail("already settled", actorId);
      if (task.status !== "SUBMITTED" && task.status !== "SPLIT") {
        return fail(cmd.vote === "PASS" ? "absence is not a pass" : "no evidence package on the record", actorId);
      }
      if (actorId === task.authorId || actorId === task.claimerId) {
        return fail("verifier must not be author, worker, or operator", actorId);
      }
      if (task.verdicts.some((item) => item.verifierId === actorId)) return fail("duplicate verifier", actorId);
      if (cmd.vote === "PASS") {
        if (!task.manifestHash || !task.rawLogHash || task.transcript === null) return fail("absence is not a pass", actorId);
        const mismatch = mismatchReason(task.pinnedInput, task.manifestHash);
        if (mismatch) return fail(mismatch, actorId);
        if (task.rawLogHash !== sha256(task.transcript)) return fail("raw log does not replay — absence is not a pass", actorId);
      }
      const votes = [...task.verdicts, { vote: cmd.vote }];
      const pass = votes.filter((item) => item.vote === "PASS").length;
      const failCount = votes.filter((item) => item.vote === "FAIL").length;
      const inconclusive = votes.filter((item) => item.vote === "INCONCLUSIVE").length;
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
        kind: "VERDICT",
        actorId,
        secret: vault[actorId] ?? "",
        storeSecret: null,
        body,
      };
    }
    case "REVOKE": {
      if (actorId !== HOUSE_ID && actorId !== cmd.targetId) {
        return fail("only the house operator or the key itself can revoke", actorId);
      }
      const target = state.principals.find((item) => item.id === cmd.targetId);
      if (!target) return fail("unknown key", actorId);
      if (target.kind === "house") return fail("house operator is labelled, not deleted, in this sandbox", actorId);
      if (target.revoked) return fail("key already revoked", actorId);
      return {
        ok: true,
        reason: "key revoked — later acts lock out",
        kind: "REVOKE",
        actorId,
        secret: vault[actorId] ?? "",
        storeSecret: null,
        body: { targetId: target.id },
      };
    }
    default: {
      const never: never = cmd;
      return fail("unknown act", never);
    }
  }
}

export function preview(log: LogEntry[], cmd: Command, vault: Vault): { ok: boolean; reason: string } {
  const decision = adjudicate(log, cmd, vault);
  return { ok: decision.ok, reason: decision.reason };
}

export function apply(log: LogEntry[], cmd: Command, vault: Vault): ApplyResult {
  const decision = adjudicate(log, cmd, vault);
  const at = cmd.at ?? new Date().toISOString();
  if (!decision.ok) {
    const actorId = commandActor(cmd);
    const ref = taskRef(cmd);
    const body: EntryBody = { attempt: cmd.type, reason: decision.reason };
    if (ref) body.taskId = ref;
    const entry = append(log, "REJECT", actorId, body, vault[actorId] || UNSIGNED, at);
    const next = [...log, entry];
    return { ok: false, reason: decision.reason, log: next, state: fold(next), storeSecret: null };
  }
  const entry = append(log, decision.kind, decision.actorId, decision.body, decision.secret, at);
  const next = [...log, entry];
  return {
    ok: true,
    reason: decision.reason,
    log: next,
    state: fold(next),
    storeSecret: decision.storeSecret,
  };
}

export function confirmSeat(log: LogEntry[], id: string, secret: string): { ok: number; bad: number } {
  let ok = 0;
  let bad = 0;
  for (const entry of log) {
    if (entry.actorId !== id) continue;
    const { hash: _hash, mac, ...rest } = entry;
    if (entryMac(rest, secret) === mac) ok += 1;
    else bad += 1;
  }
  return { ok, bad };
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
): { id: string; name: string; revoked: boolean; vote: Vote | "NOT_RUN" }[] {
  return principals
    .filter((item) => item.kind !== "house" && item.id !== task.authorId && item.id !== task.claimerId)
    .map((item) => ({
      id: item.id,
      name: item.name,
      revoked: item.revoked,
      vote: task.verdicts.find((verdict) => verdict.verifierId === item.id)?.vote ?? "NOT_RUN",
    }));
}
