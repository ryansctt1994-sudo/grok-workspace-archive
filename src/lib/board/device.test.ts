import assert from "node:assert/strict";
import { it } from "node:test";
import { EMPTY_DEVICE, readDevice, type Device } from "./device.ts";
import { genesisEntry } from "./engine.ts";
import { newSecret, sealKey } from "./keyfile.ts";
import { publicKeyOf } from "./sign.ts";

const secret = newSecret();
const device: Device = {
  key: await sealKey(secret, "correct horse battery"),
  backedUp: true,
  houseKey: publicKeyOf(secret),
  log: [genesisEntry(secret)],
  witness: { key: "", checkpoint: "" },
};

it("reads back what it saved, and starts empty", () => {
  assert.deepEqual(readDevice(JSON.stringify(device)), device);
  assert.deepEqual(readDevice(JSON.stringify(EMPTY_DEVICE)), EMPTY_DEVICE);
  assert.equal(readDevice(null), EMPTY_DEVICE);
});

it("reports damage instead of passing it off as an empty device", () => {
  const damage = [
    { key: { ...device.key, sealed: "" } },
    { key: undefined },
    { log: null },
    { houseKey: 7 },
    { witness: null },
    { witness: { key: "", checkpoint: 7 } },
  ];
  for (const edit of damage) {
    assert.equal(readDevice(JSON.stringify({ ...device, ...edit })), null, JSON.stringify(edit));
  }
  for (const raw of ["", "{", "null", "[]"]) assert.equal(readDevice(raw), null, raw);
});

it("asks for a backup again unless it is sure there is one", () => {
  assert.equal(readDevice(JSON.stringify({ ...device, backedUp: "yes" }))?.backedUp, false);
});
