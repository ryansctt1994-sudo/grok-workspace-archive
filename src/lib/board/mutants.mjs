/**
 * Standalone mutation run. Copies the board sources, deletes one guard at a
 * time, and requires the clean suite to fail. Does not edit the live engine.
 *
 *   node src/lib/board/mutants.mjs
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const cleanEngine = readFileSync(join(here, "engine.ts"), "utf8");
const files = ["sha256.ts", "demo.ts", "engine.test.ts"];

const mutants = [
  {
    id: "M1",
    name: "separation removal",
    test: "M1 separation removal is killed by the house refusal",
    apply(source) {
      const needle = 'if (actorId === HOUSE_ID) return fail("house operator cannot claim, author, or verify", actorId);\n';
      const hits = source.split(needle).length - 1;
      if (hits !== 3) throw new Error(`M1 expected 3 guards, found ${hits}`);
      return source.split(needle).join("");
    },
  },
  {
    id: "M2",
    name: "double-settle removal",
    test: "M2 double-settle is killed by already-settled and an unchanged balance",
    apply(source) {
      const needle = 'if (task.status === "PAID" || task.status === "REFUNDED") return fail("already settled", actorId);\n';
      const hits = source.split(needle).length - 1;
      if (hits !== 3) throw new Error(`M2 expected 3 guards, found ${hits}`);
      return source.split(needle).join("");
    },
  },
  {
    id: "M3",
    name: "absence-evidence removal",
    test: "M3 absence evidence is killed because an empty package is not a pass",
    apply(source) {
      const needle =
        'if (cmd.transcript.trim().length === 0 || cmd.manifestHash.trim().length === 0) {\n        return fail("evidence manifest and raw-log hash required — absence is not a pass", actorId);\n      }\n';
      const hits = source.split(needle).length - 1;
      if (hits !== 1) throw new Error(`M3 expected 1 guard, found ${hits}`);
      return source.split(needle).join("");
    },
  },
];

function runSuite(dir) {
  const result = spawnSync(
    process.execPath,
    ["--experimental-strip-types", "--test", "--test-reporter=tap", "engine.test.ts"],
    { cwd: dir, encoding: "utf8" },
  );
  return { status: result.status, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

function stage(source) {
  const dir = join(tmpdir(), `open-board-mutant-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  for (const name of files) writeFileSync(join(dir, name), readFileSync(join(here, name)));
  writeFileSync(join(dir, "engine.ts"), source);
  return dir;
}

const lines = [
  "# Open Board mutation transcript",
  `Ran: ${new Date().toISOString()}`,
  `Node: ${process.version}`,
  "Live engine.ts was not modified. Each row is a copied source with one guard deleted.",
  "",
];

let failed = false;

const cleanDir = stage(cleanEngine);
try {
  const clean = runSuite(cleanDir);
  const cleanPass = clean.status === 0 && clean.output.includes("# fail 0");
  lines.push(`CLEAN  exit=${clean.status}  ${cleanPass ? "PASS" : "FAIL — harness broken"}`);
  if (!cleanPass) {
    failed = true;
    lines.push(clean.output.trim().split("\n").slice(-12).join("\n"));
  }
} finally {
  rmSync(cleanDir, { recursive: true, force: true });
}

for (const mutant of mutants) {
  const dir = stage(mutant.apply(cleanEngine));
  try {
    const result = runSuite(dir);
    const killed = result.status !== 0 && result.output.includes(`not ok`);
    const named = result.output
      .split("\n")
      .some((line) => line.trimStart().startsWith("not ok") && line.includes(mutant.test));
    const marker = result.output
      .split("\n")
      .filter((line) => line.startsWith("not ok") || line.includes("AssertionError") || line.includes("actual:") || line.includes("expected:"))
      .slice(0, 8);
    const verdict = killed ? "KILLED" : "NOT KILLED";
    if (!killed || !named) failed = true;
    lines.push("");
    lines.push(`${mutant.id}  ${mutant.name}  exit=${result.status}  ${verdict}`);
    lines.push(`named test present in failure: ${named ? "yes" : "no"}`);
    lines.push(marker.join("\n") || "(no assertion excerpt)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

lines.push("");
lines.push("Reading, so a kill is not over-claimed:");
lines.push("M1 — deleting the three house guards lets the house verdict land (actual: verdict recorded). The suite rejects that.");
lines.push("M2 — deleting the three already-settled guards changes the refusal to the later status gate (actual: absence is not a pass). The named assertion fails. A second payment was not observed.");
lines.push("M3 — deleting the empty-package guard changes the refusal to the digest-shape gate (actual: manifest hash must be a SHA-256 hex digest). The package is still not a pass. The named assertion fails.");
lines.push("");
lines.push(failed ? "RESULT: mutation run failed" : "RESULT: 3/3 killed, clean copy still passes");
const transcript = `${lines.join("\n")}\n`;
writeFileSync(join(here, "mutants.transcript.txt"), transcript);
process.stdout.write(transcript);
process.exit(failed ? 1 : 0);
