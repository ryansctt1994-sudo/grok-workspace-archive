import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LogEntry } from "./engine.ts";
import { tamperCopy } from "./engine.ts";
import { HOUSE_PUBLIC_KEY, STAGES } from "./demo.ts";
import { newSecret } from "./keyfile.ts";
import { checkRound, settlementsByTask, terminal } from "./practice.ts";
import { publicKeyOf } from "./sign.ts";
import { signCheckpoint } from "./witness.ts";

const log = STAGES.find((item) => item.id === "settled")!.log;
const secret = newSecret();
const witnessKey = publicKeyOf(secret);
const checkpoint = signCheckpoint(log, secret, "2027-03-01T00:00:00.000Z");
const copy = (text: LogEntry[]) => structuredClone(text);

describe("round check", () => {
  it("passes two copies that agree and match the witness", () => {
    const report = checkRound({
      copies: [copy(log), copy(log)],
      houseKey: HOUSE_PUBLIC_KEY,
      checkpoint,
      witnessKey,
    });
    assert.equal(report.ok, true, report.lines.join("\n"));
    assert.ok(report.lines.some((line) => line.includes("settled exactly once")));
  });

  it("fails a cut copy against the witness checkpoint", () => {
    const cut = log.slice(0, -1);
    const report = checkRound({
      copies: [cut, copy(cut)],
      houseKey: HOUSE_PUBLIC_KEY,
      checkpoint,
      witnessKey,
    });
    assert.equal(report.ok, false);
    assert.ok(report.lines.some((line) => line.includes("missing from the end")));
  });

  it("fails copies that end in different states", () => {
    const report = checkRound({
      copies: [copy(log), log.slice(0, -1)],
      houseKey: HOUSE_PUBLIC_KEY,
    });
    assert.equal(report.ok, false);
    assert.ok(report.lines.some((line) => line.includes("disagree")));
  });

  it("fails a broken copy and a single copy", () => {
    const broken = tamperCopy(log);
    assert.equal(
      checkRound({ copies: [broken, copy(broken)], houseKey: HOUSE_PUBLIC_KEY }).ok,
      false,
    );
    assert.equal(checkRound({ copies: [copy(log)], houseKey: HOUSE_PUBLIC_KEY }).ok, false);
  });

  it("says so when there is no witness checkpoint", () => {
    const report = checkRound({ copies: [copy(log), copy(log)], houseKey: HOUSE_PUBLIC_KEY });
    assert.equal(report.ok, true);
    assert.ok(report.lines.some((line) => line.startsWith("NOTE")));
  });
});

describe("terminal state", () => {
  it("is the same for a copy made from JSON and the original", () => {
    const again = JSON.parse(JSON.stringify(log)) as LogEntry[];
    assert.deepEqual(terminal(again, HOUSE_PUBLIC_KEY), terminal(log, HOUSE_PUBLIC_KEY));
    assert.equal(terminal(log, HOUSE_PUBLIC_KEY).chain, "intact");
  });

  it("counts settlements from the log, one per settled task", () => {
    const counts = Object.values(settlementsByTask(log));
    assert.ok(counts.length >= 1);
    assert.ok(counts.every((count) => count === 1));
  });
});
