import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DRILL_WITNESS_KEY, HOUSE_PUBLIC_KEY, SECRETS, STAGES } from "./demo.ts";
import {
  apply,
  genesisEntry,
  HOUSE_ID,
  type Command,
  type LogEntry,
  type Vault,
} from "./engine.ts";
import { newSecret } from "./keyfile.ts";
import { publicKeyOf } from "./sign.ts";
import { compareLogs, isDemoKey, parseLog, type Incoming } from "./sync.ts";

const AT = "2027-02-01T00:00:00.000Z";
const houseSecret = newSecret();
const house = publicKeyOf(houseSecret);
const start = [genesisEntry(houseSecret, AT)];

const act = (log: LogEntry[], cmd: Command, vault: Vault = {}) => {
  const result = apply(log, { ...cmd, at: AT }, vault);
  assert.equal(result.ok, true, result.reason);
  return result.log;
};
const join = (log: LogEntry[], name: string, secret = newSecret()) =>
  act(log, { type: "REGISTER", name, kind: "human", secret });
const reason = (result: Incoming) => (result.kind === "refused" ? result.reason : result.kind);

const one = join(start, "First Person");
const two = join(one, "Second Person");

describe("taking in someone else's log", () => {
  it("joins a board and follows it as it grows", () => {
    assert.deepEqual(compareLogs([], two, house), { kind: "newer", added: 3 });
    assert.deepEqual(compareLogs(one, two, house), { kind: "newer", added: 1 });
    assert.deepEqual(compareLogs(two, structuredClone(two), house), { kind: "same" });
  });

  it("never swaps a log for an older copy", () => {
    assert.equal(
      reason(compareLogs(two, one, house)),
      "this is an older copy: it has 2 entries, yours has 3",
    );
  });

  it("names what would be lost when two people added at once", () => {
    const other = join(join(one, "Third Person"), "Fourth Person");
    const result = compareLogs(two, other, house);
    assert.equal(result.kind, "fork");
    if (result.kind !== "fork") return;
    assert.equal(result.added, 2);
    assert.deepEqual(result.dropped, [two[2]]);
  });

  it("refuses another board, even one the same house started again", () => {
    const secret = newSecret();
    const elsewhere = [genesisEntry(secret, AT)];
    assert.match(reason(compareLogs(two, elsewhere, house)), /not the expected house key/);
    const restarted = [genesisEntry(houseSecret, "2027-03-01T00:00:00.000Z")];
    assert.equal(reason(compareLogs(two, restarted, house)), "this is a different board");
  });

  it("refuses a broken log and a key that is not one", () => {
    const edited = two.map((entry) => (entry.seq === 1 ? { ...entry, at: "later" } : entry));
    assert.match(reason(compareLogs(one, edited, house)), /broken at seq 1: hash mismatch/);
    assert.match(reason(compareLogs([], [], house)), /log is empty/);
    for (const key of ["", "house", house.toUpperCase(), ` ${house}`]) {
      assert.equal(reason(compareLogs([], two, key)), "that is not a house public key");
    }
  });
});

describe("demo keys", () => {
  it("knows every key that ships with the demo", () => {
    const shipped = [
      HOUSE_PUBLIC_KEY,
      ...[...Object.values(SECRETS), DRILL_WITNESS_KEY].map(publicKeyOf),
    ];
    for (const key of shipped) assert.equal(isDemoKey(key), true, key);
    for (const { vault } of STAGES) {
      for (const secret of Object.values(vault)) assert.equal(isDemoKey(publicKeyOf(secret)), true);
    }
    assert.equal(isDemoKey(house), false);
  });

  it("refuses them as the house and as a seat", () => {
    const demo = STAGES[0]!;
    assert.match(reason(compareLogs([], demo.log, HOUSE_PUBLIC_KEY)), /demo house key/);
    const seated = join(one, "Sly Person", SECRETS.north);
    assert.match(reason(compareLogs(one, seated, house)), /^Sly Person uses a demo key/);
  });
});

describe("a board made on a device", () => {
  it("is out of reach of the demo house key", () => {
    const mint: Command = { type: "MINT", actorId: HOUSE_ID, toId: HOUSE_ID, amount: 1 };
    const demoHouse = STAGES[0]!.vault[HOUSE_ID]!;
    assert.equal(
      apply(one, mint, { [HOUSE_ID]: demoHouse }).reason,
      "local key does not match this seat",
    );
    assert.equal(apply(one, mint, { [HOUSE_ID]: houseSecret }).ok, true);
  });
});

describe("reading a pasted log", () => {
  it("takes a list and nothing else", () => {
    assert.deepEqual(parseLog(JSON.stringify(two)), two);
    for (const text of ["", "nope", "{}", "null", "7"]) assert.equal(parseLog(text), null);
    assert.match(reason(compareLogs([], parseLog("[null]")!, house)), /^the log is broken at seq 0/);
  });
});
