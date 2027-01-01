import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { newSecret, openKey, parseKeyFile, sealKey, type KeyFile } from "./keyfile.ts";
import { publicKeyOf } from "./sign.ts";

const PASS = "correct horse battery";
const secret = newSecret();
const file = await sealKey(secret, PASS);

describe("key file", () => {
  it("makes a different key every time", () => {
    const keys = new Set(Array.from({ length: 50 }, newSecret));
    assert.equal(keys.size, 50);
    for (const key of keys) assert.match(key, /^[0-9a-f]{64}$/);
  });

  it("opens with its passphrase and only with it", async () => {
    assert.equal(await openKey(file, PASS), secret);
    assert.equal(await openKey(file, `${PASS}.`), null);
  });

  it("holds neither the key nor the passphrase, and never repeats itself", async () => {
    const text = JSON.stringify(file);
    assert.equal(text.includes(secret), false);
    assert.equal(text.includes(PASS), false);
    assert.equal(file.publicKey, publicKeyOf(secret));
    const again = await sealKey(secret, PASS);
    assert.notEqual(again.salt, file.salt);
    assert.notEqual(again.iv, file.iv);
    assert.notEqual(again.sealed, file.sealed);
  });

  it("cannot be relabelled or edited", async () => {
    const other = publicKeyOf(newSecret());
    const flipped = (file.sealed[0] === "0" ? "1" : "0") + file.sealed.slice(1);
    for (const edit of [{ publicKey: other }, { iterations: 600_001 }, { sealed: flipped }]) {
      assert.equal(await openKey({ ...file, ...edit }, PASS), null);
    }
  });

  it("accepts an accented passphrase typed either way", async () => {
    const sealed = await sealKey(secret, "caf\u00e9 au lait noir");
    assert.equal(await openKey(sealed, "cafe\u0301 au lait noir"), secret);
  });

  it("refuses a short passphrase", async () => {
    await assert.rejects(sealKey(secret, "x".repeat(11)), /too short/);
  });

  it("survives being saved as text, and turns away anything else", () => {
    assert.deepEqual(parseKeyFile(JSON.stringify(file)), file);
    assert.equal(parseKeyFile("not json"), null);
    for (const value of [null, 7, [], {}]) assert.equal(parseKeyFile(JSON.stringify(value)), null);
    const edits: Record<keyof KeyFile, unknown[]> = {
      v: ["openboard-key-v0"],
      publicKey: ["ab", 7],
      iterations: [1, 599_999, 5_000_001, "600000", 600_000.5],
      salt: ["", "zz"],
      iv: ["", "zz"],
      sealed: ["", "abc", null],
    };
    for (const [field, values] of Object.entries(edits)) {
      for (const value of values) {
        assert.equal(
          parseKeyFile(JSON.stringify({ ...file, [field]: value })),
          null,
          `${field}=${value}`,
        );
      }
    }
  });
});
