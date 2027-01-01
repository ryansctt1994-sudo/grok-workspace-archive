/**
 * The live board in a real browser: five people on five devices, each with a
 * key of their own, settle one task by passing the log around. Then the ways a
 * key or a log could be lost, stolen or swapped.
 *
 *   node scripts/live-board-e2e.mjs <url> <screenshot-dir>
 *
 * Needs the built app (npm run build, then vite preview) and Node 22.18+.
 * Set CHROMIUM_PATH to use a browser other than the one Playwright installs.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { DRILL_WITNESS_KEY, SECRETS } from "../src/lib/board/demo.ts";
import { openKey, parseKeyFile } from "../src/lib/board/keyfile.ts";

const [, , base, shots] = process.argv;
const url = new URL("/live", base).href;
const PASS = "a long enough passphrase";
const STORE = "openboard.live.v1";
const results = [];
const ok = (n, c, d = "") => results.push(`${c ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`);
const dir = mkdtempSync(join(tmpdir(), "live-board-e2e-"));
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });

/** One person's device. Notes every outside request and every script it is served. */
async function device(name, viewport = { width: 1280, height: 900 }) {
  const ctx = await browser.newContext({ viewport, acceptDownloads: true });
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"]);
  const page = await ctx.newPage();
  page.setDefaultTimeout(15_000);
  const seen = { errors: [], outside: [], code: [] };
  page.on("pageerror", (e) => seen.errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && seen.errors.push(m.text()));
  page.on("request", (r) => {
    if (!r.url().startsWith(new URL(base).origin) && !/^(data|blob):/.test(r.url()))
      seen.outside.push(r.url());
  });
  page.on("response", async (r) => {
    if (/javascript|html/.test(r.headers()["content-type"] ?? "")) {
      seen.code.push(await r.text().catch(() => ""));
    }
  });
  const response = await page.goto(url, { waitUntil: "networkidle" });
  const me = { name, ctx, page, seen, headers: response.headers() };
  me.note = () => page.getByTestId("note").innerText();
  me.saved = () => page.evaluate((k) => JSON.parse(localStorage[k]), STORE);
  me.press = (label) => page.getByRole("button", { name: label, exact: true }).click();
  me.take = async (text) => {
    await page.getByLabel("Someone else’s newer copy").fill(text);
    await me.press("Check and take it");
    return me.note();
  };
  me.desk = () => page.getByText(/^Desk — post/).click();
  return me;
}

async function createKey({ page, press, name }) {
  await page.getByLabel(/^New passphrase/).fill(PASS);
  await page.getByLabel("Same passphrase again").fill(PASS);
  await press("Create my key");
  await page.getByTestId("backup-first").waitFor();
  const [file] = await Promise.all([page.waitForEvent("download"), press("Download key backup")]);
  const path = join(dir, `${name}.json`);
  await file.saveAs(path);
  return { path, publicKey: await page.getByTestId("my-key").innerText() };
}

const log = async (who) => JSON.stringify((await who.saved()).log);
const guard = (name, fn) => fn().catch((e) => ok(name, false, String(e).split("\n")[0]));

try {
  const [house, author, worker, north, south] = await Promise.all(
    ["house", "author", "worker", "north", "south"].map((name) => device(name)),
  );
  const people = [house, author, worker, north, south];

  await guard("protection", async () => {
    const policy = house.headers["content-security-policy"] ?? "";
    ok(
      "the page is served locked down",
      policy.includes("default-src 'none'") &&
        !policy.includes("unsafe") &&
        house.headers["cross-origin-opener-policy"] === "same-origin",
    );
    const tried = await house.page.evaluate(async () => {
      const load = (src, text) =>
        new Promise((done) => {
          const s = document.createElement("script");
          s.onload = () => done(true);
          s.onerror = () => done(false);
          if (src) s.src = src;
          else s.textContent = text;
          document.head.append(s);
          if (!src) done(Boolean(window.injected));
        });
      return {
        outside: await load("https://grok.com/grok-app-builder/extensions.js"),
        inline: await load("", "window.injected = true"),
        send: await fetch("/").then(
          () => true,
          () => false,
        ),
      };
    });
    ok(
      "an added script does not run and nothing can be sent",
      !tried.outside && !tried.inline && !tried.send,
      JSON.stringify(tried),
    );
    house.seen.errors.length = 0; // those three refusals are logged by the browser
    house.seen.outside.length = 0;
  });

  await guard("keys", async () => {
    const start = house.page.getByRole("button", { name: "Start a board with my key" });
    ok("no board can start without a key", await start.isDisabled());
    await house.page.getByLabel(/^New passphrase/).fill("short");
    await house.press("Create my key");
    const short = await house.page.getByRole("alert").innerText();
    await house.page.getByLabel(/^New passphrase/).fill(PASS);
    await house.page.getByLabel("Same passphrase again").fill(`${PASS}x`);
    await house.press("Create my key");
    const differ = await house.page.getByRole("alert").innerText();
    ok("a short or mistyped passphrase is refused", /12/.test(short) && /different/.test(differ));
    const keys = await Promise.all(people.map(createKey));
    people.forEach((who, i) => Object.assign(who, keys[i]));
    ok("five devices made five different keys", new Set(keys.map((k) => k.publicKey)).size === 5);
  });

  await guard("settle a task", async () => {
    await house.press("Start a board with my key");
    ok(
      "the board's house key is the operator's own",
      (await house.saved()).houseKey === house.publicKey,
    );
    const pass = async (from, to) => to.take(await log(from));

    const seats = [
      [author, "Ada"],
      [worker, "Will"],
      [north, "Nia"],
      [south, "Sol"],
    ];
    let holder = house;
    for (const [who, seat] of seats) {
      await who.page.getByLabel(/^House public key/).fill(house.publicKey);
      await who.page.getByLabel("The board’s log").fill(await log(holder));
      await who.press("Check and join");
      await who.page.getByLabel("Name").fill(seat);
      await who.press("Take a seat");
      await who.page
        .getByTestId("my-seat")
        .filter({ hasText: `You are ${seat}` })
        .waitFor();
      holder = who;
    }
    await pass(south, house);
    await house.desk();
    await house.page.getByLabel(/^Grant 20/).selectOption({ label: "Ada" });
    await house.press("Grant recognition");
    await pass(house, author);
    await author.desk();
    await author.page.getByLabel("Title").fill("Hash the ferry ledger");
    await author.page.getByLabel("Pinned input").fill("ferry-ledger|v1");
    await author.page.getByLabel("Known defects").fill("None known.");
    await author.press("Post unreserved challenge");
    await author.press("Reserve 20 until verification");
    await pass(author, worker);
    await worker.press("Claim the task");
    await worker.page.getByLabel("Transcript").fill("Hashed the pinned text with sha256sum.");
    await worker.press("Hash the pinned input");
    await worker.press("File evidence");
    await pass(worker, north);
    await north.press("Vote PASS");
    await pass(north, south);
    await south.press("Vote PASS");
    for (const who of [house, author, worker, north]) await pass(south, who);
    const settled = await Promise.all(
      people.map(async ({ page }) => [
        await page.getByTestId("task-status").innerText(),
        await page.getByTestId("chain-status").innerText(),
      ]),
    );
    ok(
      "five people settle a task by passing the log",
      settled.every(([task, chain]) => task.includes("PAID") && chain.includes("CHAIN INTACT")),
      settled[0].join(" ").replace(/\n/g, " "),
    );
    const signers = new Set((await house.saved()).log.map((entry) => entry.actorId));
    ok("every seat signed its own entries", signers.size === 5);
    await worker.page.screenshot({ path: `${shots}/live-settled.png`, fullPage: true });
  });

  await guard("secrets", async () => {
    let found = 0;
    for (const who of people) {
      const secret = await openKey(parseKeyFile(readFileSync(who.path, "utf8")), PASS);
      const stored = await who.page.evaluate(() =>
        JSON.stringify([
          { ...localStorage },
          { ...sessionStorage },
          document.documentElement.outerHTML,
        ]),
      );
      if (!secret || stored.includes(secret) || stored.includes(PASS)) found += 1;
    }
    ok("no private key or passphrase is stored or shown anywhere", found === 0);
    const code = people.flatMap((who) => who.seen.code).join("\n");
    ok(
      "the live page ships no demo private key",
      code.length > 100_000 &&
        ![...Object.values(SECRETS), DRILL_WITNESS_KEY, "proto-v0-"].some((s) => code.includes(s)),
      `${Math.round(code.length / 1000)} kB checked`,
    );
  });

  await guard("fork and old copies", async () => {
    const before = await log(house);
    const old = JSON.stringify(JSON.parse(before).slice(0, 4));
    ok("an older copy is turned away", (await house.take(old)).includes("older copy"));
    const edited = JSON.parse(before);
    edited[3].body.name = "Mallory";
    ok(
      "an edited copy is turned away",
      (await house.take(JSON.stringify(edited))).includes("broken at seq 3"),
    );
    ok("neither changed the board", (await log(house)) === before);

    await house.press("Grant recognition");
    await author.page.getByLabel("Title").fill("A second task");
    await author.page.getByLabel("Pinned input").fill("second|v1");
    await author.press("Post unreserved challenge");
    const mine = await log(house);
    await house.page.getByLabel("Someone else’s newer copy").fill(await log(author));
    await house.press("Check and take it");
    const fork = await house.page.getByTestId("fork").innerText();
    ok(
      "two people acting at once is shown, not settled silently",
      fork.includes("MINT · House operator") && (await log(house)) === mine,
    );
    await house.page.screenshot({ path: `${shots}/live-fork.png`, fullPage: true });
    await house.press("Take their copy");
    await house.press("Drop mine and take theirs");
    ok("the other copy is taken once agreed", (await log(house)) === (await log(author)));
  });

  await guard("lock and restore", async () => {
    await north.take(await log(author));
    await north.page.reload({ waitUntil: "networkidle" });
    await north.page.getByLabel("Unlock your key").waitFor();
    ok(
      "a refresh locks the key and keeps the board",
      (await north.page.getByRole("button", { name: /^(Claim|Vote|Reserve)/ }).count()) === 0 &&
        (await north.page.getByTestId("chain-status").innerText()).includes("CHAIN INTACT"),
    );
    await north.page.getByLabel("Passphrase", { exact: true }).fill("not the passphrase");
    await north.press("Unlock");
    ok(
      "a wrong passphrase does not unlock",
      (await north.page.getByRole("alert").innerText()).includes("does not open"),
    );
    await north.page.getByLabel("Passphrase", { exact: true }).fill(PASS);
    await north.press("Unlock");
    await north.page
      .getByRole("button", { name: "Claim the task" })
      .or(north.page.getByRole("button", { name: "Lock" }))
      .first()
      .waitFor();

    const phone = await device("phone", { width: 390, height: 844 });
    await phone.page.getByText("I have a key backup").click();
    await phone.page.getByLabel("Key backup file").setInputFiles(north.path);
    await phone.page.getByLabel("Its passphrase").fill(PASS);
    await phone.press("Restore my key");
    await phone.page.getByTestId("my-key").waitFor();
    await phone.page.getByLabel(/^House public key/).fill(house.publicKey);
    await phone.page.getByLabel("The board’s log").fill(await log(north));
    await phone.press("Check and join");
    ok(
      "a backup brings the same seat back on another device",
      (await phone.page.getByTestId("my-seat").innerText()).includes("You are Nia"),
    );
    const over = await phone.page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    ok("no sideways scroll on a phone", over <= 0, `overflow ${over}px`);
    await phone.page.screenshot({ path: `${shots}/live-phone.png`, fullPage: true });
    ok("no errors on the phone", phone.seen.errors.length === 0, phone.seen.errors.join(" | "));
  });

  await guard("two tabs", async () => {
    const other = await south.ctx.newPage();
    await other.goto(url, { waitUntil: "networkidle" });
    await south.take(await log(author));
    const newest = await log(south);
    await other.getByLabel("Passphrase", { exact: true }).fill(PASS);
    await other.getByRole("button", { name: "Unlock" }).click();
    await other.getByRole("button", { name: "Lock", exact: true }).waitFor();
    await other.getByText(/^Desk — post/).click();
    await other.getByLabel("Title").fill("From a stale tab");
    await other.getByLabel("Pinned input").fill("stale|v1");
    await other.getByRole("button", { name: "Post unreserved challenge" }).click();
    ok(
      "a stale tab cannot overwrite a newer log",
      (await other.getByTestId("note").innerText()).includes("changed in another tab") &&
        (await log(south)) === newest,
    );
    await other.close();
  });

  await guard("witness", async () => {
    const script = fileURLToPath(new URL("./witness.mjs", import.meta.url));
    const run = (...args) =>
      spawnSync(process.execPath, ["--no-warnings", script, ...args, "--dir", join(dir, "w")], {
        encoding: "utf8",
      }).stdout;
    const file = join(dir, "log.json");
    writeFileSync(file, await log(author));
    const key = run("init", "--house", house.publicKey).trim().split("\n").at(-1);
    const signed = run("sign", file);
    await author.page.getByText("Check against a witness").click();
    await author.page.getByLabel(/^Witness public key/).fill(key);
    await author.page.getByLabel("Checkpoint", { exact: true }).fill(signed);
    const status = await author.page.getByTestId("chain-status").innerText();
    ok(
      "the outside witness works with the real house key",
      status.includes("WITNESSED TO"),
      status.replace(/\n/g, " "),
    );
    // The house rewrites the end of the log: valid on its own, but not what was witnessed.
    await south.page.getByText("Check against a witness").click();
    await south.page.getByLabel(/^Witness public key/).fill(key);
    await south.page.getByLabel("Checkpoint", { exact: true }).fill(signed);
    const { log: full } = await house.saved();
    await house.page.evaluate(
      ([k, n]) => {
        const saved = JSON.parse(localStorage[k]);
        saved.log = saved.log.slice(0, n);
        localStorage[k] = JSON.stringify(saved);
      },
      [STORE, full.length - 1],
    );
    await house.page.reload({ waitUntil: "networkidle" });
    await house.page.getByLabel("Passphrase", { exact: true }).fill(PASS);
    await house.press("Unlock");
    await house.desk();
    await house.press("Grant recognition");
    await house.press("Grant recognition");
    ok(
      "a rewritten copy from the house is refused by anyone with a checkpoint",
      (await south.take(await log(house))).includes("does not match your witness"),
    );
  });

  await guard("unprotected copies", async () => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.route(
      (u) => u.hostname === "grok.com",
      (r) => r.fulfill({ status: 200, contentType: "text/javascript", body: "" }),
    );
    await page.goto(base, { waitUntil: "networkidle" });
    await page.evaluate(() => history.pushState({}, "", "/live"));
    await page.getByTestId("keys-off").waitFor();
    ok(
      "reached from the demo without a fresh load, it will not handle keys",
      (await page.getByLabel(/passphrase/i).count()) === 0,
    );
    await page.goto(base, { waitUntil: "networkidle" });
    const framed = await page.evaluate(
      () =>
        new Promise((done) => {
          const frame = document.createElement("iframe");
          frame.src = "/live";
          frame.onload = () => {
            let text = "";
            try {
              text = frame.contentDocument?.body?.innerText ?? "";
            } catch {
              /* blocked */
            }
            done(text);
          };
          document.body.append(frame);
        }),
    );
    ok("the demo page cannot frame it", framed === "", framed.slice(0, 60));
    const opened = await page.evaluate(async () => {
      const w = window.open("/live");
      await new Promise((r) => setTimeout(r, 2500));
      try {
        return w.closed ? "severed" : w.document.body.innerText;
      } catch {
        return "severed";
      }
    });
    ok("the demo page cannot open and read it", opened === "severed", opened.slice(0, 60));
  });

  await guard("damage", async () => {
    await worker.page.evaluate((k) => (localStorage[k] = "{oops"), STORE);
    await worker.page.reload({ waitUntil: "networkidle" });
    await worker.page.getByTestId("damaged").waitFor();
    ok(
      "unreadable saved data is reported and left alone",
      (await worker.page.evaluate((k) => localStorage[k], STORE)) === "{oops",
    );
  });

  const errors = people.flatMap((who) => who.seen.errors);
  const outside = people.flatMap((who) => who.seen.outside);
  ok("no errors on any device", errors.length === 0, errors.join(" | ").slice(0, 300));
  ok("no device contacted an outside server", outside.length === 0, outside.join(" "));
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
console.log(results.join("\n"));
process.exit(results.some((r) => r.startsWith("FAIL")) ? 1 : 0);
