import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { HOUSE_PUBLIC_KEY, STAGES } from "./demo.ts";

const script = fileURLToPath(new URL("../../../scripts/witness.mjs", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "open-board-witness-test-"));
after(() => rmSync(root, { recursive: true, force: true }));

const run = (...args: string[]) => {
  const result = spawnSync(
    process.execPath,
    ["--experimental-strip-types", "--no-warnings", script, ...args],
    { encoding: "utf8" },
  );
  return { status: result.status, out: result.stdout, err: result.stderr };
};
const file = (name: string, value: unknown) => {
  const path = join(root, name);
  writeFileSync(path, JSON.stringify(value));
  return path;
};
const log = STAGES.find((item) => item.id === "settled")!.log;
const full = file("full.json", log);
const cut = file("cut.json", log.slice(0, -1));

describe("witness command", () => {
  it("creates a private key, signs, and catches a cut log", () => {
    const dir = join(root, "main");
    const created = run("init", "--house", HOUSE_PUBLIC_KEY, "--dir", dir);
    assert.equal(created.status, 0, created.err);
    const witness = created.out.trim().split("\n").at(-1)!;
    assert.match(witness, /^[0-9a-f]{64}$/);

    const { secret } = JSON.parse(readFileSync(join(dir, "witness-key.json"), "utf8"));
    assert.equal(created.out.includes(secret), false);
    if (process.platform !== "win32") {
      assert.equal(statSync(join(dir, "witness-key.json")).mode & 0o077, 0);
    }

    const early = run("sign", cut, "--dir", dir);
    assert.equal(JSON.parse(early.out).size, 11);
    const checkpoint = join(root, "checkpoint.json");
    assert.equal(run("sign", full, "--dir", dir, "--out", checkpoint).status, 0);
    assert.equal(readFileSync(checkpoint, "utf8").includes(secret), false);

    const trust = ["--witness", witness, "--house", HOUSE_PUBLIC_KEY];
    assert.match(run("check", full, checkpoint, ...trust).out, /^OK: all 12 witnessed entries/);
    const caught = run("check", cut, checkpoint, ...trust);
    assert.equal(caught.status, 1);
    assert.match(caught.err, /^REFUSED: 1 entry missing from the end/);

    const before = readFileSync(join(dir, "history.json"), "utf8");
    const rollback = run("sign", cut, "--dir", dir);
    assert.equal(rollback.status, 1);
    assert.equal(rollback.out, "");
    assert.match(rollback.err, /Nothing was signed/);
    assert.equal(readFileSync(join(dir, "history.json"), "utf8"), before);

    const again = run("sign", full, "--dir", dir);
    assert.equal(again.out, readFileSync(checkpoint, "utf8"));
    assert.match(run("show", "--dir", dir).out, /checkpoints signed {2}2/);
  });

  it("will not replace a witness, forget its history, or run twice at once", () => {
    const dir = join(root, "guarded");
    run("init", "--house", HOUSE_PUBLIC_KEY, "--dir", dir);
    const key = readFileSync(join(dir, "witness-key.json"), "utf8");
    assert.match(run("init", "--house", HOUSE_PUBLIC_KEY, "--dir", dir).err, /already a witness/);
    assert.equal(readFileSync(join(dir, "witness-key.json"), "utf8"), key);

    mkdirSync(join(dir, "lock"));
    const locked = run("sign", full, "--dir", dir);
    assert.equal(locked.status, 2);
    assert.match(locked.err, /another run is using/);
    rmSync(join(dir, "lock"), { recursive: true });

    rmSync(join(dir, "history.json"));
    const forgot = run("sign", full, "--dir", dir);
    assert.equal(forgot.status, 2);
    assert.match(forgot.err, /history is missing/);
    assert.match(run("init", "--house", HOUSE_PUBLIC_KEY, "--dir", dir).err, /already a witness/);
  });

  it("explains a mistake instead of crashing", () => {
    const nowhere = ["--dir", join(root, "nowhere")];
    const cases: [string[], RegExp][] = [
      [[], /^usage:/],
      [["sign"], /^usage:/],
      [["init", "--wat"], /usage:/],
      [["init", ...nowhere], /--house needs a public key/],
      [["sign", full, ...nowhere], /Run init first/],
      [["show", ...nowhere], /Run init first/],
      [["sign", join(root, "none.json"), ...nowhere], /cannot read the log/],
      [["sign", file("object.json", {}), ...nowhere], /not a list of entries/],
      [
        ["check", full, full, "--witness", HOUSE_PUBLIC_KEY, "--house", HOUSE_PUBLIC_KEY],
        /is not a checkpoint/,
      ],
    ];
    for (const [args, message] of cases) {
      const result = run(...args);
      assert.equal(result.status, 2, args.join(" "));
      assert.match(result.err, message);
      assert.doesNotMatch(result.err, /\n {4}at /);
    }
  });
});
