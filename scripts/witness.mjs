#!/usr/bin/env node
/**
 * The outside witness for an Open Board log. Run it on a machine the board's
 * operator does not control. See WITNESS.md.
 *
 *   node scripts/witness.mjs init  --house <house public key>
 *   node scripts/witness.mjs sign  <log.json> [--out checkpoint.json]
 *   node scripts/witness.mjs show
 *   node scripts/witness.mjs check <log.json> <checkpoint.json> --witness <key> --house <key>
 *
 * The witness key and the history of what it signed live in ~/.open-board-witness,
 * or in --dir. Exit status: 0 fine, 1 the log or checkpoint was refused, 2 could
 * not run.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { publicKeyOf } from "../src/lib/board/sign.ts";
import { checkAgainstWitness, parseCheckpoint, witnessLog } from "../src/lib/board/witness.ts";

const USAGE = `usage:
  node scripts/witness.mjs init  --house <house public key> [--dir <folder>]
  node scripts/witness.mjs sign  <log.json> [--out <file>] [--dir <folder>]
  node scripts/witness.mjs show  [--dir <folder>]
  node scripts/witness.mjs check <log.json> <checkpoint.json> --witness <key> --house <key>`;

/** Stops with a message instead of a stack trace. */
class Stop extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}
const cannot = (message) => new Stop(message, 2);
const refused = (message) => new Stop(`REFUSED: ${message}`, 1);

function readJson(path, what) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw cannot(`cannot read the ${what}: ${path}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw cannot(`the ${what} is not JSON: ${path}`);
  }
}

function readLog(path) {
  const log = readJson(path, "log");
  if (!Array.isArray(log)) throw cannot(`the log is not a list of entries: ${path}`);
  return log;
}

function readCheckpoint(value, what) {
  const checkpoint = parseCheckpoint(JSON.stringify(value));
  if (!checkpoint) throw cannot(`the ${what} is not a checkpoint`);
  return checkpoint;
}

function publicKey(value, name) {
  if (!/^[0-9a-f]{64}$/.test(value ?? "")) {
    throw cannot(`${name} needs a public key: 64 characters, 0-9 and a-f`);
  }
  return value;
}

/** Replace a file in one step, so a crash leaves the old one or the new one. */
function save(path, value) {
  writeFileSync(`${path}.tmp`, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}

function paths(dir) {
  return { key: join(dir, "witness-key.json"), history: join(dir, "history.json") };
}

function init(dir, houseKey) {
  const at = paths(dir);
  if (existsSync(at.key) || existsSync(at.history)) {
    throw cannot(`there is already a witness in ${dir}. Nothing was changed.`);
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const secret = randomBytes(32).toString("hex");
  save(at.history, []);
  save(at.key, { secret, witness: publicKeyOf(secret), house: houseKey });
  return publicKeyOf(secret);
}

/** A witness that forgot its history could sign a cut log, so a missing file is a stop. */
function load(dir) {
  const at = paths(dir);
  if (!existsSync(at.key)) throw cannot(`no witness in ${dir}. Run init first.`);
  if (!existsSync(at.history)) {
    throw cannot(`the history is missing from ${dir}. Restore it from a backup before signing.`);
  }
  const { secret, house } = readJson(at.key, "witness key");
  if (typeof secret !== "string" || secret.length < 32) throw cannot("the witness key is damaged");
  const rows = readJson(at.history, "history");
  if (!Array.isArray(rows)) throw cannot("the history is damaged");
  const history = rows.map((row) => readCheckpoint(row, "history"));
  return { secret, house: publicKey(house, "the saved house key"), history };
}

/** Two runs at once could each sign a different log, so only one may hold the folder. */
function withLock(dir, work) {
  const lock = join(dir, "lock");
  try {
    mkdirSync(lock);
  } catch (error) {
    if (error.code === "ENOENT") throw cannot(`no witness in ${dir}. Run init first.`);
    if (error.code !== "EEXIST") throw error;
    throw cannot(`another run is using ${dir}. If none is, remove the empty folder ${lock}.`);
  }
  try {
    return work();
  } finally {
    rmdirSync(lock);
  }
}

function sign(dir, logPath) {
  const log = readLog(logPath);
  return withLock(dir, () => {
    const { secret, house, history } = load(dir);
    const outcome = witnessLog(log, history, secret, house, new Date().toISOString());
    if (!outcome.ok) throw refused(`${outcome.reason}. Nothing was signed.`);
    if (outcome.added) save(paths(dir).history, [...history, outcome.checkpoint]);
    return outcome;
  });
}

function main() {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        dir: { type: "string", default: join(homedir(), ".open-board-witness") },
        house: { type: "string" },
        witness: { type: "string" },
        out: { type: "string" },
      },
    });
  } catch (error) {
    throw cannot(`${error.message}\n${USAGE}`);
  }
  const { values, positionals } = parsed;
  const [command, ...files] = positionals;
  const wants = (count) => {
    if (files.length !== count) throw cannot(USAGE);
  };

  if (command === "init") {
    wants(0);
    const key = init(values.dir, publicKey(values.house, "--house"));
    console.log(`Witness created in ${values.dir}. Back that folder up and keep it private.`);
    console.log(`Public key to share:\n${key}`);
  } else if (command === "sign") {
    wants(1);
    const { checkpoint, added } = sign(values.dir, files[0]);
    const text = `${JSON.stringify(checkpoint, null, 2)}\n`;
    if (values.out) writeFileSync(values.out, text);
    else process.stdout.write(text);
    console.error(
      added
        ? `Signed ${checkpoint.size} entries.`
        : `Nothing new since ${checkpoint.at}. This is the same checkpoint.`,
    );
  } else if (command === "show") {
    wants(0);
    const { secret, house, history } = load(values.dir);
    console.log(`witness public key  ${publicKeyOf(secret)}`);
    console.log(`house public key    ${house}`);
    console.log(`checkpoints signed  ${history.length}`);
    if (history.length) console.log(JSON.stringify(history[history.length - 1], null, 2));
  } else if (command === "check") {
    wants(2);
    const trust = {
      witnessKey: publicKey(values.witness, "--witness"),
      houseKey: publicKey(values.house, "--house"),
    };
    const checkpoint = readCheckpoint(readJson(files[1], "checkpoint"), "checkpoint file");
    const result = checkAgainstWitness(readLog(files[0]), checkpoint, trust);
    if (!result.ok) throw refused(result.reason);
    console.log(
      `OK: all ${result.size} witnessed entries are present and unchanged. ${result.newer} newer, not witnessed yet.`,
    );
  } else {
    throw cannot(USAGE);
  }
}

try {
  main();
} catch (error) {
  if (!(error instanceof Stop)) throw error;
  console.error(error.message);
  process.exitCode = error.status;
}
