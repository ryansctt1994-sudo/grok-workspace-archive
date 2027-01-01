import { type BoardState, type Command, type LogEntry } from "@/lib/board/engine";
import { checkAgainstWitness, parseCheckpoint, type WitnessCheck } from "@/lib/board/witness";

/** What the demo board and the live board share in words, looks and witness checks. */
export const inputClass =
  "w-full border border-line bg-bg px-3 py-3 text-sm text-fg outline-none placeholder:text-muted";
export const btn =
  "inline-flex min-h-11 items-center justify-center border border-line bg-raised px-4 text-sm text-fg disabled:opacity-40";
export const btnBrass =
  "inline-flex min-h-11 items-center justify-center bg-brass px-4 text-sm font-medium text-brass-ink disabled:opacity-40";

export type WitnessInput = { key: string; checkpoint: string };
export type WitnessView =
  | { kind: "none" }
  | { kind: "incomplete"; text: string }
  | { kind: "checked"; result: WitnessCheck };

export function readWitness(log: LogEntry[], input: WitnessInput, houseKey: string): WitnessView {
  const key = input.key.trim();
  const text = input.checkpoint.trim();
  if (!text) return { kind: "none" };
  const checkpoint = parseCheckpoint(text);
  if (!checkpoint) return { kind: "incomplete", text: "That is not a witness checkpoint." };
  if (!key) return { kind: "incomplete", text: "Add the witness’s public key to check this." };
  return {
    kind: "checked",
    result: checkAgainstWitness(log, checkpoint, { witnessKey: key, houseKey }),
  };
}

/** The witness signed something this log does not contain. */
export function contradicts(view: WitnessView): boolean {
  if (view.kind !== "checked" || view.result.ok) return false;
  return ["cut", "rewritten", "other-log"].includes(view.result.problem);
}

export function recognitionOf(status: string | undefined): string {
  switch (status) {
    case "OPEN":
      return "posted";
    case "FUNDED":
      return "reserved";
    case "CLAIMED":
      return "claimed";
    case "SUBMITTED":
      return "demonstrated";
    case "SPLIT":
      return "split";
    case "PAID":
      return "recognized";
    case "REFUNDED":
      return "returned";
    default:
      return "none";
  }
}
export function who(state: BoardState, id: string | null): string {
  if (!id) return "—";
  return state.principals.find((item) => item.id === id)?.name ?? id;
}

export function say(reason: string): string {
  switch (reason) {
    case "already settled":
      return "already recognized — once is the record";
    case "escrow released exactly once":
      return "recognized exactly once";
    case "escrow refunded exactly once":
      return "reservation returned exactly once";
    case "escrow must be funded before claim":
      return "nothing is reserved yet — a claim cannot create recognition";
    case "escrow locked before work":
      return "recognition reserved before the work";
    case "escrow already locked":
      return "already reserved";
    case "insufficient test credit to fund escrow":
      return "not enough held recognition to reserve";
    case "test credit minted — not money":
      return "recognition granted — not money, not redeemable";
    case "only the house operator mints test credit":
      return "only the house operator grants recognition";
    case "mint must be 1–100 test credit":
      return "a grant must be 1–100, and it is still not money";
    case "bounty must be 1–100 test credit":
      return "the illustrative weight must be 1–100";
    default:
      return reason;
  }
}

export function short(value: string | null | undefined): string {
  if (!value) return "absent";
  if (value.length < 22) return value;
  return `${value.slice(0, 8)}…${value.slice(-6)}`;
}

export function sameAct(a: Command, b: Command): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
