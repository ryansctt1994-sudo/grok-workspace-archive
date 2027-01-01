import {
  apply,
  fold,
  genesisEntry,
  HOUSE_ID,
  principalId,
  type Command,
  type LogEntry,
  type Vault,
} from "./engine.ts";
import { sha256 } from "./sha256.ts";
import { publicKeyOf } from "./sign.ts";

const HOUSE_KEY = "proto-v0-house-key-not-for-production";
/** The one house key this sandbox accepts a log from. */
export const HOUSE_PUBLIC_KEY = publicKeyOf(HOUSE_KEY);
/** Signs the cut drill only. It ships with the page, so it is not an outside witness. */
export const DRILL_WITNESS_KEY = "proto-v0-drill-witness-key-not-for-production";

export const SECRETS = {
  author: "proto-v0-author-key-not-for-production",
  worker: "proto-v0-worker-key-not-for-production",
  north: "proto-v0-north-key-not-for-production",
  south: "proto-v0-south-key-not-for-production",
  east: "proto-v0-east-key-not-for-production",
};

export const NAMES = {
  author: "Ledger Author",
  worker: "Recompute Worker",
  north: "Verifier North",
  south: "Verifier South",
  east: "Verifier East",
};

export const IDS = {
  author: principalId(publicKeyOf(SECRETS.author)),
  worker: principalId(publicKeyOf(SECRETS.worker)),
  north: principalId(publicKeyOf(SECRETS.north)),
  south: principalId(publicKeyOf(SECRETS.south)),
  east: principalId(publicKeyOf(SECRETS.east)),
};

export const PIN = "ferry-ledger|v0|one-sequence-space";
export const DEFECTS = "A trailing newline is a different input and is excluded from credit.";
export const TITLE = "Pin and recompute one digest";
export const TRANSCRIPT = "Seat recomputed SHA-256 over the pinned bytes. No substitution. No trailing newline.";
export const FAIL_REASON = "The transcript does not say which tool produced the digest.";

function population(): Command[] {
  return [
    { type: "REGISTER", name: NAMES.author, kind: "human", secret: SECRETS.author },
    { type: "REGISTER", name: NAMES.worker, kind: "agent", secret: SECRETS.worker },
    { type: "REGISTER", name: NAMES.north, kind: "human", secret: SECRETS.north },
    { type: "REGISTER", name: NAMES.south, kind: "human", secret: SECRETS.south },
    { type: "MINT", actorId: HOUSE_ID, toId: IDS.author, amount: 40 },
  ];
}

const TASK = `t-${population().length + 1}`;

function post(): Command {
  return {
    type: "POST",
    actorId: IDS.author,
    title: TITLE,
    pinnedInput: PIN,
    knownDefects: DEFECTS,
    bounty: 20,
  };
}

function fund(): Command {
  return { type: "FUND", actorId: IDS.author, taskId: TASK };
}

function claim(): Command {
  return { type: "CLAIM", actorId: IDS.worker, taskId: TASK };
}

function submit(manifestHash: string): Command {
  return { type: "SUBMIT", actorId: IDS.worker, taskId: TASK, transcript: TRANSCRIPT, manifestHash };
}

function vote(actorId: string, choice: "PASS" | "FAIL"): Command {
  const reason = choice === "FAIL" ? FAIL_REASON : undefined;
  return { type: "VERDICT", actorId, taskId: TASK, vote: choice, reason };
}

export function run(cmds: Command[]): { log: LogEntry[]; vault: Vault } {
  let log = [genesisEntry(HOUSE_KEY)];
  const vault: Vault = { [HOUSE_ID]: HOUSE_KEY };
  cmds.forEach((cmd, index) => {
    const stamped = { ...cmd, at: cmd.at ?? `2027-01-01T00:00:${String(index + 1).padStart(2, "0")}.000Z` };
    const result = apply(log, stamped, vault);
    if (!result.ok) throw new Error(`${cmd.type} setup failed: ${result.reason}`);
    log = result.log;
    if (result.storeSecret) vault[result.storeSecret.id] = result.storeSecret.secret;
  });
  return { log, vault };
}

export type StageTry = { label: string; command: Command; expect: string };

export type Stage = {
  id: string;
  label: string;
  blurb: string;
  log: LogEntry[];
  vault: Vault;
  seatId: string;
  try?: StageTry;
  tamper?: boolean;
};

function stage(
  id: string,
  label: string,
  blurb: string,
  cmds: Command[],
  seatId: string,
  attempt?: StageTry,
  tamper?: boolean,
): Stage {
  const built = run(cmds);
  const taskId = fold(built.log).tasks[0]?.id;
  if (cmds.some((cmd) => cmd.type === "POST") && taskId !== TASK) {
    throw new Error(`${id} task id drifted to ${taskId ?? "none"}`);
  }
  return { id, label, blurb, log: built.log, vault: built.vault, seatId, try: attempt, tamper };
}

export function buildStages(): Stage[] {
  const pop = population();
  const good = sha256(PIN);
  const bad = sha256(`${PIN}\n`);
  const opened = [...pop, post()];
  const funded = [...opened, fund()];
  const claimed = [...funded, claim()];
  const filed = [...claimed, submit(good)];
  const filedBad = [...claimed, submit(bad)];
  const onePass = [...filed, vote(IDS.north, "PASS")];
  const settled = [...onePass, vote(IDS.south, "PASS")];
  const split = [...onePass, vote(IDS.south, "FAIL"), { type: "REGISTER" as const, name: NAMES.east, kind: "human" as const, secret: SECRETS.east }];
  const refunded = [...filed, vote(IDS.north, "FAIL"), vote(IDS.south, "FAIL")];
  const locked = [...settled, { type: "REVOKE" as const, actorId: HOUSE_ID, targetId: IDS.worker }];

  return [
    stage(
      "settled",
      "Recognized",
      "Two independent passes recorded the recognition in the same entry as the second pass. A later pass must not award it again.",
      settled,
      IDS.north,
      { label: "Try to recognize again", command: vote(IDS.north, "PASS"), expect: "already settled" },
    ),
    stage(
      "escrow",
      "Reserve",
      "The challenge is posted and nothing is reserved yet. A claim now has to fail closed.",
      opened,
      IDS.worker,
      { label: "Claim before funding", command: claim(), expect: "escrow must be funded before claim" },
    ),
    stage(
      "criteria",
      "Criteria",
      "An empty pinned input is an empty criterion. The post must not land.",
      pop,
      IDS.author,
      {
        label: "Post with an empty pin",
        command: {
          type: "POST",
          actorId: IDS.author,
          title: TITLE,
          pinnedInput: "",
          knownDefects: "none",
          bounty: 20,
        },
        expect: "criteria required",
      },
    ),
    stage(
      "author",
      "Author",
      "The reservation is locked. The author is not the contributor and must not take the claim.",
      funded,
      IDS.author,
      { label: "Author takes the claim", command: { type: "CLAIM", actorId: IDS.author, taskId: TASK }, expect: "author cannot claim" },
    ),
    stage(
      "absence",
      "Absence",
      "No manifest and no transcript. That package must not be filed, and it is not a pass.",
      claimed,
      IDS.worker,
      {
        label: "File an empty package",
        command: { type: "SUBMIT", actorId: IDS.worker, taskId: TASK, transcript: "", manifestHash: "" },
        expect: "absence is not a pass",
      },
    ),
    stage(
      "mismatch",
      "Mismatch",
      "The manifest is the pinned input plus a trailing newline — the disclosed defect. A pass must be refused.",
      filedBad,
      IDS.north,
      { label: "Pass the bad digest", command: vote(IDS.north, "PASS"), expect: "not a pass" },
    ),
    stage(
      "duplicate",
      "Duplicate",
      "North already passed. The same verifier does not get a second vote.",
      onePass,
      IDS.north,
      { label: "Vote North again", command: vote(IDS.north, "PASS"), expect: "duplicate verifier" },
    ),
    stage(
      "house",
      "House",
      "The house operator runs the log. The house does not get a verdict.",
      filed,
      HOUSE_ID,
      { label: "House casts a pass", command: vote(HOUSE_ID, "PASS"), expect: "house operator cannot claim, author, or verify" },
    ),
    stage(
      "split",
      "Split",
      "One pass, one fail. Recognition stays reserved until a third verifier, East, breaks the tie.",
      split,
      IDS.east,
      { label: "East casts the third pass", command: vote(IDS.east, "PASS"), expect: "escrow released exactly once" },
    ),
    stage(
      "refund",
      "Returned",
      "Two fails, each with a written reason, returned the reservation once. The demonstration did not hold, and that result stays in the log.",
      refunded,
      IDS.north,
      { label: "Attempt another recognition", command: vote(IDS.north, "PASS"), expect: "already settled" },
    ),
    stage(
      "lockout",
      "Lockout",
      "The worker key is revoked. The next act is a lockout, recorded in the log.",
      locked,
      IDS.worker,
      {
        label: "Revoked worker posts",
        command: {
          type: "POST",
          actorId: IDS.worker,
          title: "Should not land",
          pinnedInput: PIN,
          knownDefects: DEFECTS,
          bounty: 20,
        },
        expect: "revoked key is locked out",
      },
    ),
    stage(
      "tamper",
      "Tamper",
      "The live chain should still verify. A one-byte copy must not.",
      settled,
      HOUSE_ID,
      undefined,
      true,
    ),
  ];
}

export const STAGES = buildStages();
