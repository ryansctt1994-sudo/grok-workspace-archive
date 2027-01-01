/**
 * Standalone mutation run. Copies the board sources, breaks one thing at a
 * time, and requires the suite to fail. Does not edit the live engine.
 *
 * Part 1 is the named mutants: each must be killed by its own named test.
 * Part 2 is the guard sweep: every early refusal in the files below is deleted
 * on its own, so a rule no test protects shows up as a survivor.
 *
 *   node src/lib/board/mutants.mjs
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
/** Each of these is swept, and tested by its own suite. */
const swept = ["engine", "witness", "keyfile", "sync", "device"];
const files = [
  ...["sha256.ts", "sign.ts", "demo.ts"],
  ...swept.flatMap((file) => [`${file}.ts`, `${file}.test.ts`]),
];
/** @param {string} file */
const cleanSource = (file) => readFileSync(join(here, `${file}.ts`), "utf8");
const cleanEngine = cleanSource("engine");
const nodeModules = join(here, "../../../node_modules");

/** @typedef {{ id: string, name: string, test: string, needle: string, replacement: string, count: number, reading: string }} Mutant */
/** @typedef {{ file: string, source: string }} Change one file as it should be for the run */
/** @typedef {{ status: number | null, output: string }} SuiteRun */

/** @type {Mutant[]} */
const mutants = [
  {
    id: "M1",
    name: "separation removal",
    test: "M1 separation removal is killed by the house refusal",
    needle:
      'if (actorId === HOUSE_ID) return fail("house operator cannot claim, author, or verify");\n',
    replacement: "",
    count: 3,
    reading: "deleting the three house guards lets the house verdict land. The suite rejects that.",
  },
  {
    id: "M2",
    name: "double-settle removal",
    test: "M2 double-settle is killed by already-settled and an unchanged balance",
    needle:
      'if (task.status === "PAID" || task.status === "REFUNDED") return fail("already settled");\n',
    replacement: "",
    count: 3,
    reading:
      "deleting the three already-settled guards changes the refusal to the later status gate. The named assertion fails. A second payment was not observed.",
  },
  {
    id: "M3",
    name: "absence-evidence removal",
    test: "M3 absence evidence is killed because an empty package is not a pass",
    needle:
      'if (cmd.transcript.trim().length === 0 || cmd.manifestHash.trim().length === 0) {\n        return fail("evidence manifest and raw-log hash required — absence is not a pass");\n      }\n',
    replacement: "",
    count: 1,
    reading:
      "deleting the empty-package guard changes the refusal to the digest-shape gate. The package is still not a pass. The named assertion fails.",
  },
  {
    id: "M4",
    name: "ambiguous log encoding",
    test: "M4 ambiguous encoding is killed because an erased settlement breaks the chain",
    needle: `  return JSON.stringify(
    Object.keys(body)
      .sort()
      .map((key) => [key, body[key]]),
  );
`,
    replacement:
      '  return Object.keys(body).sort().map((key) => `${key}=${String(body[key])}`).join("\\n");\n',
    count: 1,
    reading:
      "going back to the v1 key=value lines lets a settlement be erased from a copy while its hash still checks.",
  },
  {
    id: "M5",
    name: "claim stays with a revoked worker",
    test: "M5 a revoked claimant releases the task",
    needle: 'if (item.status === "CLAIMED" && item.claimerId === body.targetId) {',
    replacement: "if (false) {",
    count: 1,
    reading: "without the release, the escrow stays locked behind a key that can no longer act.",
  },
  {
    id: "M6",
    name: "lockout cancels votes",
    test: "M6 a vote stands after its verifier is locked out",
    needle: "if (principal) principal.revoked = true;\n",
    replacement:
      "if (principal) principal.revoked = true;\n    for (const item of tasks) {\n      if (item.settlementSeq === null) item.verdicts = item.verdicts.filter((v) => v.verifierId !== body.targetId);\n    }\n",
    count: 1,
    reading: "cancelling a cast vote lets the house undo a verdict it does not like.",
  },
];

/** @param {string} source @param {Mutant} mutant */
function applyMutant(source, mutant) {
  const hits = source.split(mutant.needle).length - 1;
  if (hits !== mutant.count) {
    throw new Error(`${mutant.id} expected ${mutant.count} site(s), found ${hits}`);
  }
  return source.split(mutant.needle).join(mutant.replacement);
}

/**
 * Every early refusal in one file, each as a source with only that one deleted.
 * @param {string} file @param {string} clean
 */
function guardSweep(file, clean) {
  const rows = clean.split("\n");
  const refusal =
    /throw new|return\s+(?:null;|fail\(|broken\(|refuse\(|\{\s*(?:ok: false|\.\.\.fail\())/;
  const found = [];
  for (let first = 0; first < rows.length; first++) {
    const row = rows[first] ?? "";
    const indent = /^( +)if \(/.exec(row)?.[1];
    if (indent === undefined) continue;
    let last = first;
    if (/[{(]$/.test(row)) {
      while (last < rows.length && rows[last] !== `${indent}}`) last++;
    } else if (!row.endsWith(";")) {
      while (!(rows[last] ?? "").endsWith(";")) last++;
    }
    const text = rows.slice(first, last + 1).join("\n");
    if (!refusal.test(text) || text.split(/\bif \(/).length !== 2) continue;
    if (file === "engine" && /return null;/.test(text)) continue;
    found.push({
      file,
      line: first + 1,
      text: text.replace(/\s+/g, " ").trim(),
      source: [...rows.slice(0, first), ...rows.slice(last + 1)].join("\n"),
    });
  }
  return found;
}

/** @param {Change} change @returns {Promise<SuiteRun>} */
function runSuite({ file, source }) {
  const dir = mkdtempSync(join(tmpdir(), "open-board-mutant-"));
  for (const name of files) writeFileSync(join(dir, name), readFileSync(join(here, name)));
  writeFileSync(join(dir, "package.json"), '{"type":"module"}');
  symlinkSync(nodeModules, join(dir, "node_modules"), "junction");
  writeFileSync(join(dir, `${file}.ts`), source);
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--experimental-strip-types", "--test", "--test-reporter=tap", `${file}.test.ts`],
      { cwd: dir },
    );
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, output }));
  }).finally(() => rmSync(dir, { recursive: true, force: true }));
}

/** @param {Change[]} changes @returns {Promise<SuiteRun[]>} */
async function runAll(changes) {
  /** @type {SuiteRun[]} */
  const results = new Array(changes.length);
  let next = 0;
  const worker = async () => {
    while (next < changes.length) {
      const index = next++;
      results[index] = await runSuite(/** @type {Change} */ (changes[index]));
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, availableParallelism()) }, worker));
  return results;
}

/** @param {SuiteRun} run */
const killed = (run) => run.status !== 0 && run.output.includes("not ok");

const sweeps = swept.map((file) => guardSweep(file, cleanSource(file)));
if (sweeps.some((found) => found.length === 0)) throw new Error("guard sweep matched nothing");
const guards = sweeps.flat();
const all = await runAll([
  ...swept.map((file) => ({ file, source: cleanSource(file) })),
  ...mutants.map((mutant) => ({
    file: "engine",
    source: applyMutant(cleanEngine, mutant),
  })),
  ...guards,
]);
const cleanRuns = all.slice(0, swept.length);
const runs = all.slice(swept.length);

const lines = [
  "# Open Board mutation transcript",
  `Ran: ${new Date().toISOString()}`,
  `Node: ${process.version}`,
  "Live sources were not modified. Each row is a copied source with one change.",
  "",
];
let failed = false;

const cleanPass = cleanRuns.every((run) => run.status === 0 && run.output.includes("# fail 0"));
lines.push(
  `CLEAN  exit=${cleanRuns.map((run) => run.status).join(",")}  ${cleanPass ? "PASS" : "FAIL — harness broken"}`,
);
if (!cleanPass) {
  failed = true;
  for (const run of cleanRuns) {
    lines.push(run.output.trim().split("\n").slice(-12).join("\n"));
  }
}

let namedKills = 0;
mutants.forEach((mutant, index) => {
  const run = /** @type {SuiteRun} */ (runs[index]);
  const rows = run.output.split("\n");
  const named = rows.some(
    (line) => line.trimStart().startsWith("not ok") && line.includes(mutant.test),
  );
  if (killed(run) && named) namedKills += 1;
  else failed = true;
  lines.push("");
  lines.push(
    `${mutant.id}  ${mutant.name}  exit=${run.status}  ${killed(run) ? "KILLED" : "NOT KILLED"}`,
  );
  lines.push(`named test present in failure: ${named ? "yes" : "no"}`);
  lines.push(`reading: ${mutant.reading}`);
});

lines.push("");
lines.push(
  `GUARD SWEEP  ${swept.map((file, index) => `${sweeps[index]?.length} ${file}`).join(", ")} refusals, one deleted per run`,
);
let survivors = 0;
guards.forEach((guard, index) => {
  const dead = killed(/** @type {SuiteRun} */ (runs[mutants.length + index]));
  if (!dead) survivors += 1;
  lines.push(`${dead ? "KILLED  " : "SURVIVED"}  ${guard.file}.ts:${guard.line}  ${guard.text}`);
});
if (survivors > 0) failed = true;

lines.push("");
lines.push(
  `RESULT: ${failed ? "FAILED" : "PASSED"} — named ${namedKills}/${mutants.length} killed, guards ${guards.length - survivors}/${guards.length} killed, clean copy ${cleanPass ? "passes" : "fails"}`,
);
const transcript = `${lines.join("\n")}\n`;
writeFileSync(join(here, "mutants.transcript.txt"), transcript);
process.stdout.write(transcript);
process.exit(failed ? 1 : 0);
