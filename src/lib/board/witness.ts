import { verifyChain, type LogEntry } from "./engine.ts";
import { publicKeyOf, signText, verifyText } from "./sign.ts";

/**
 * A chain check cannot see entries cut off the end: what is left still links up.
 * A witness closes that gap. It signs how long the log was and its last hash, so
 * a shorter or different log can be told apart later. It only helps when someone
 * other than the log's operator holds the witness key and its history.
 */
export const CHECKPOINT_VERSION = "openboard-checkpoint-v1";

export type Checkpoint = {
  v: typeof CHECKPOINT_VERSION;
  /** Hash of the genesis entry: which log this is about. */
  log: string;
  /** Number of entries the witness saw. */
  size: number;
  /** Hash of the last entry it saw, which fixes every entry before it. */
  head: string;
  at: string;
  witness: string;
  sig: string;
};

export type WitnessTrust = { witnessKey: string; houseKey: string };

export type WitnessProblem =
  "untrusted" | "bad-signature" | "broken" | "other-log" | "cut" | "rewritten";

export type WitnessCheck =
  | { ok: true; size: number; newer: number }
  | { ok: false; problem: WitnessProblem; reason: string };

function fail(problem: WitnessProblem, reason: string): WitnessCheck {
  return { ok: false, problem, reason };
}

const entries = (count: number) => `${count} ${count === 1 ? "entry" : "entries"}`;

function checkpointText(checkpoint: Omit<Checkpoint, "sig">): string {
  const { v, log, size, head, at, witness } = checkpoint;
  return JSON.stringify([v, log, size, head, at, witness]);
}

/** Sign a log as it stands. This does no checking: a witness goes through `witnessLog`. */
export function signCheckpoint(log: LogEntry[], secret: string, at: string): Checkpoint {
  const partial = {
    v: CHECKPOINT_VERSION,
    log: log[0]!.hash,
    size: log.length,
    head: log[log.length - 1]!.hash,
    at,
    witness: publicKeyOf(secret),
  } as const;
  return { ...partial, sig: signText(checkpointText(partial), secret) };
}

/** Read a pasted or saved checkpoint, or null if it is not one. */
export function parseCheckpoint(text: string): Checkpoint | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { v, log, size, head, at, witness, sig } = value as Record<string, unknown>;
  const texts = [log, head, at, witness, sig].every((item) => typeof item === "string");
  if (v !== CHECKPOINT_VERSION || !texts) return null;
  if (!Number.isSafeInteger(size) || (size as number) < 1) return null;
  return { v, log, size, head, at, witness, sig } as Checkpoint;
}

/**
 * Does this log still hold everything the witness saw? The two keys have to come
 * from the witness and the house themselves, not from whoever supplied the log.
 */
export function checkAgainstWitness(
  log: LogEntry[],
  checkpoint: Checkpoint,
  trust: WitnessTrust,
): WitnessCheck {
  if (checkpoint.witness !== trust.witnessKey) {
    return fail("untrusted", "the checkpoint is from a different witness key");
  }
  if (!verifyText(checkpointText(checkpoint), checkpoint.sig, trust.witnessKey)) {
    return fail("bad-signature", "the witness signature does not verify");
  }
  const chain = verifyChain(log, trust.houseKey);
  if (!chain.ok) return fail("broken", `the log is broken at seq ${chain.at}: ${chain.reason}`);
  if (log[0]?.hash !== checkpoint.log) {
    return fail("other-log", "this is not the log the witness signed");
  }
  if (log.length < checkpoint.size) {
    const missing = entries(checkpoint.size - log.length);
    return fail(
      "cut",
      `${missing} missing from the end: the witness saw ${checkpoint.size}, this log has ${log.length}`,
    );
  }
  if (log[checkpoint.size - 1]?.hash !== checkpoint.head) {
    return fail(
      "rewritten",
      `the first ${entries(checkpoint.size)} are not the ones the witness signed`,
    );
  }
  return { ok: true, size: checkpoint.size, newer: log.length - checkpoint.size };
}

export type WitnessOutcome =
  { ok: true; checkpoint: Checkpoint; added: boolean } | { ok: false; reason: string };

/**
 * One turn of a witness: sign the log only if it checks out and extends every
 * checkpoint this witness has already signed. It never signs two histories.
 */
export function witnessLog(
  log: LogEntry[],
  history: Checkpoint[],
  secret: string,
  houseKey: string,
  at: string,
): WitnessOutcome {
  const chain = verifyChain(log, houseKey);
  if (!chain.ok) {
    return { ok: false, reason: `the log is broken at seq ${chain.at}: ${chain.reason}` };
  }
  const trust = { witnessKey: publicKeyOf(secret), houseKey };
  for (const signed of history) {
    const check = checkAgainstWitness(log, signed, trust);
    if (!check.ok) return { ok: false, reason: check.reason };
  }
  const latest = history[history.length - 1];
  if (latest?.size === log.length) return { ok: true, checkpoint: latest, added: false };
  return { ok: true, checkpoint: signCheckpoint(log, secret, at), added: true };
}
