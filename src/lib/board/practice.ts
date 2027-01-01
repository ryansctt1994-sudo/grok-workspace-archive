import type { LogEntry } from "./engine.ts";
import { fold, verifyChain } from "./engine.ts";
import { checkAgainstWitness, type Checkpoint } from "./witness.ts";

export type Terminal = { chain: string; head: string; length: number; summary: string };

/** What a copy of the log settles to, in a form two copies can be compared on. */
export function terminal(log: LogEntry[], houseKey: string): Terminal {
  const chain = verifyChain(log, houseKey);
  const state = fold(log);
  const summary = JSON.stringify({
    seats: state.principals.map((item) => [item.id, item.revoked]),
    balances: state.balances,
    tasks: state.tasks.map((task) => ({
      id: task.id,
      status: task.status,
      escrow: task.escrow,
      claimerId: task.claimerId,
      settlementSeq: task.settlementSeq,
      verdicts: task.verdicts.map((item) => [item.verifierId, item.vote]),
    })),
  });
  return {
    chain: chain.ok ? "intact" : `broken at ${chain.at}: ${chain.reason}`,
    head: log.at(-1)?.hash ?? "none",
    length: log.length,
    summary,
  };
}

/** Settlements per task, counted from the log itself. Each task may settle once. */
export function settlementsByTask(log: LogEntry[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const entry of log) {
    if (entry.body.settlement === "PAID" || entry.body.settlement === "REFUNDED") {
      const id = String(entry.body.taskId);
      counts[id] = (counts[id] ?? 0) + 1;
    }
  }
  return counts;
}

/** Refused attempts that are on the record, so they can be seen and counted. */
export function refusals(log: LogEntry[]): string[] {
  return log
    .filter((entry) => entry.kind === "REJECT")
    .map(
      (entry) =>
        `seq ${entry.seq}: ${String(entry.body.attempt)} refused — ${String(entry.body.reason)}`,
    );
}

export type RoundInput = {
  copies: LogEntry[][];
  houseKey: string;
  checkpoint?: Checkpoint;
  witnessKey?: string;
};

export type RoundReport = { ok: boolean; lines: string[] };

/** Independent copies must agree, each settle at most once, and match the witness. */
export function checkRound(input: RoundInput): RoundReport {
  const lines: string[] = [];
  let ok = true;
  const pass = (line: string) => lines.push(`PASS  ${line}`);
  const fail = (line: string) => {
    ok = false;
    lines.push(`FAIL  ${line}`);
  };

  if (input.copies.length < 2) fail("need at least two independent copies to compare");
  const terminals = input.copies.map((copy) => terminal(copy, input.houseKey));
  terminals.forEach((item, index) => {
    const name = `copy ${index + 1}`;
    if (item.chain === "intact") {
      pass(`${name}: chain intact, ${item.length} entries, head ${item.head.slice(0, 12)}`);
    } else {
      fail(`${name}: ${item.chain}`);
    }
  });

  const [first] = terminals;
  if (
    first &&
    terminals.every((item) => item.head === first.head && item.summary === first.summary)
  ) {
    pass("every copy settles to the same state");
  } else if (first) {
    fail("copies disagree on the final state");
  }

  input.copies.forEach((copy, index) => {
    for (const [task, count] of Object.entries(settlementsByTask(copy))) {
      if (count === 1) pass(`copy ${index + 1}: task ${task} settled exactly once`);
      else fail(`copy ${index + 1}: task ${task} settled ${count} times`);
    }
  });

  if (input.checkpoint && input.witnessKey) {
    input.copies.forEach((copy, index) => {
      const check = checkAgainstWitness(copy, input.checkpoint!, {
        witnessKey: input.witnessKey!,
        houseKey: input.houseKey,
      });
      if (check.ok) {
        pass(`copy ${index + 1}: matches the witness checkpoint (${check.size} witnessed)`);
      } else {
        fail(`copy ${index + 1}: ${check.reason}`);
      }
    });
  } else {
    lines.push("NOTE  no witness checkpoint: entries cut off the end would not show");
  }

  for (const line of refusals(input.copies[0] ?? [])) lines.push(`INFO  ${line}`);
  return { ok, lines };
}
