#!/usr/bin/env node
/**
 * Checks independent copies of a practice round's log against each other and,
 * if given, against the witness checkpoint. See PRACTICE.md.
 *
 *   node --experimental-strip-types scripts/practice-check.mjs \
 *     --house <house public key> [--witness <witness key> --checkpoint <file>] \
 *     <copy.json> <copy.json> [<copy.json> ...]
 *
 * Exit status: 0 passed, 1 a check failed, 2 could not run.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { checkRound } from "../src/lib/board/practice.ts";
import { parseCheckpoint } from "../src/lib/board/witness.ts";

const USAGE = `usage:
  node --experimental-strip-types scripts/practice-check.mjs --house <key> [--witness <key> --checkpoint <file>] <copy.json> <copy.json> [...]`;

function stop(message) {
  console.error(message);
  console.error(USAGE);
  process.exit(2);
}

let args;
try {
  args = parseArgs({
    allowPositionals: true,
    options: {
      house: { type: "string" },
      witness: { type: "string" },
      checkpoint: { type: "string" },
    },
  });
} catch (error) {
  stop(String(error.message));
}
const { values, positionals } = args;
if (!values.house) stop("--house is required");
if (positionals.length < 2) stop("give at least two copies of the log");
if (Boolean(values.checkpoint) !== Boolean(values.witness)) {
  stop("--checkpoint and --witness go together");
}

let copies;
let checkpoint;
try {
  copies = positionals.map((file) => JSON.parse(readFileSync(file, "utf8")));
  if (values.checkpoint) {
    checkpoint = parseCheckpoint(readFileSync(values.checkpoint, "utf8"));
    if (!checkpoint) stop("the checkpoint file is not a witness checkpoint");
  }
} catch (error) {
  if (error instanceof SyntaxError || error.code === "ENOENT") stop(String(error.message));
  throw error;
}

const report = checkRound({
  copies,
  houseKey: values.house,
  checkpoint,
  witnessKey: values.witness,
});
console.log(report.lines.join("\n"));
console.log(report.ok ? "ROUND CHECK PASSED" : "ROUND CHECK FAILED");
process.exit(report.ok ? 0 : 1);
