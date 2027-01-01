/**
 * Browser journeys against a running Open Board: every demo case, refresh, payer,
 * revocation, written fail reasons, the outside witness, and mobile width.
 *
 *   node scripts/open-board-e2e.mjs <url> <screenshot-dir>
 *
 * Set CHROMIUM_PATH to use a browser other than the one Playwright installs.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
const [, , url, shots] = process.argv;
const witnessScript = fileURLToPath(new URL("./witness.mjs", import.meta.url));
const results = [];
const ok = (n, c, d = "") => results.push(`${c ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`);
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const open = async (opts = {}, seed) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...opts });
    if (seed) await ctx.addInitScript(seed);
    const page = await ctx.newPage();
    const errors = [];
    await page.route(
      (u) => u.hostname === "grok.com",
      (r) => r.fulfill({ status: 200, contentType: "text/javascript", body: "" }),
    );
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await page.goto(url, { waitUntil: "networkidle" });
    page.setDefaultTimeout(6000);
    return { ctx, page, errors };
  };
  const reason = (p) => p.getByTestId("last-reason").innerText();
  const guard = (name, fn) => fn().catch((e) => ok(name, false, String(e).split("\n")[0]));
  await Promise.all([
    guard("stages", async () => {
      const { page, errors } = await open();
      ok(
        "chain intact on load",
        (await page.getByTestId("chain-status").innerText()).includes("CHAIN INTACT"),
      );
      for (const t of await page.getByRole("tab").all()) {
        const label = await t.innerText();
        await t.click();
        if (label === "Tamper") {
          await page.getByRole("button", { name: "Flip one byte on a copy" }).click();
          const n = await page.getByTestId("tamper-note").innerText();
          ok("case Tamper", n.includes("Copy broke") && n.includes("chain intact"), n);
          continue;
        }
        if (await page.getByRole("button", { name: /^Sit as/ }).count())
          await page.getByRole("button", { name: /^Sit as/ }).click();
        await page.getByTestId("try-act").click();
        const r = await reason(page);
        ok(
          `case ${label}`,
          r.includes("invariant held") &&
            (await page.getByTestId("chain-status").innerText()).includes("CHAIN INTACT"),
          r,
        );
      }
      ok("no console or page errors", errors.length === 0, errors.join(" | "));
    }),
    guard("persistence", async () => {
      const { page } = await open();
      await page.getByRole("tab", { name: "Split" }).click();
      await page.getByTestId("try-act").click();
      const before = await page.getByTestId("chain-status").innerText();
      await page.reload({ waitUntil: "networkidle" });
      const after = await page.getByTestId("chain-status").innerText();
      ok(
        "log survives a refresh",
        before === after &&
          after.includes("CHAIN INTACT") &&
          (await page.getByTestId("task-status").innerText()).includes("PAID"),
        after.replace(/\n/g, " "),
      );
      await page.evaluate(() => {
        const s = JSON.parse(localStorage["openboard.v4"]);
        s.log[5].body.amount = 99;
        localStorage["openboard.v4"] = JSON.stringify(s);
      });
      await page.reload({ waitUntil: "networkidle" });
      const broke = await page.getByTestId("chain-status").innerText();
      ok(
        "an edited saved log shows a break and why",
        broke.includes("CHAIN BREAK 5") &&
          (await page.getByTestId("chain-reason").innerText()).includes("hash mismatch"),
        broke.replace(/\n/g, " "),
      );
    }),
    guard("old storage", async () => {
      const { page } = await open({}, () =>
        localStorage.setItem(
          "openboard.v2",
          JSON.stringify({
            stageId: "settled",
            log: [
              {
                seq: 0,
                prev: "GENESIS",
                kind: "GENESIS",
                actorId: "op-house",
                at: "",
                mac: "",
                body: {},
                hash: "old",
              },
            ],
            vault: {},
          }),
        ),
      );
      ok(
        "an old v2 saved log is not shown as broken",
        (await page.getByTestId("chain-status").innerText()).includes("CHAIN INTACT"),
      );
    }),
    guard("payer", async () => {
      const { page } = await open();
      const seat = (n) => page.locator("aside button[aria-pressed]", { hasText: n }).click();
      await page.getByRole("tab", { name: "Reserve" }).click();
      await seat("House operator");
      await page.getByText("Desk — post, register").click();
      await page.locator("form select").selectOption({ label: "Verifier North" });
      await page.getByRole("button", { name: "Grant recognition" }).click();
      await seat("Verifier North");
      await page.getByRole("button", { name: /Reserve 20 until/ }).click();
      await seat("Recompute Worker");
      await page.getByRole("button", { name: "Claim the task" }).click();
      await page.getByRole("button", { name: "Hash the pinned input" }).click();
      await page.getByRole("button", { name: "File evidence" }).click();
      await seat("Verifier North");
      const offered = await page.getByRole("button", { name: /^Vote / }).count();
      await page.getByRole("button", { name: "Fail", exact: true }).click();
      const r = await reason(page);
      ok(
        "the payer is not offered a vote and a forced one is refused",
        offered === 0 && r.includes("verifier must not be the payer"),
        r,
      );
      const card = await page.getByTestId("task-card").innerText();
      const den = card.slice(card.indexOf("DENOMINATOR"));
      ok(
        "the payer is out of the verifier list",
        !den.includes("North") && den.includes("South"),
        den.replace(/\n/g, " ").slice(0, 80),
      );
      await page.screenshot({ path: `${shots}/payer.png` });
    }),
    guard("fail reason", async () => {
      const { page } = await open();
      const seat = (n) => page.locator("aside button[aria-pressed]", { hasText: n }).click();
      await page.getByRole("tab", { name: "House" }).click();
      await seat("Verifier North");
      await page.getByRole("button", { name: "Vote FAIL" }).click();
      const no = await reason(page);
      ok("a fail without a reason is refused", no.includes("a fail needs a written reason"), no);
      await page.getByLabel(/Reason for a fail/).fill("Could not tell which tool was used.");
      await page.getByRole("button", { name: "Vote FAIL" }).click();
      const card = await page.getByTestId("task-card").innerText();
      ok(
        "a fail with a reason is recorded and shown",
        (await reason(page)).includes("RECORDED") && card.includes("Could not tell which tool"),
      );
      await seat("House operator");
      await page.getByText("Desk — post, register").click();
      await page.getByRole("button", { name: "Revoke Verifier North" }).click();
      const after = await page.getByTestId("task-card").innerText();
      ok(
        "a locked-out verifier's vote still counts",
        /revoked[\s\S]*FAIL · still counts/.test(after),
      );
      await page.screenshot({ path: `${shots}/locked-out.png`, fullPage: true });
    }),
    guard("reopen", async () => {
      const { page } = await open();
      const seat = (n) => page.locator("aside button[aria-pressed]", { hasText: n }).click();
      await page.getByRole("tab", { name: "Absence" }).click();
      await seat("House operator");
      await page.getByText("Desk — post, register").click();
      await page.getByRole("button", { name: "Revoke Recompute Worker" }).click();
      const st = await page.getByTestId("task-status").innerText();
      await seat("Verifier North");
      await page.getByRole("button", { name: "Claim the task" }).click();
      ok(
        "a revoked worker's task can be claimed by someone else",
        st.includes("FUNDED") &&
          (await page.getByTestId("task-status").innerText()).includes("CLAIMED"),
      );
    }),
    guard("witness", async () => {
      const { ctx, page, errors } = await open();
      await ctx.grantPermissions(["clipboard-read", "clipboard-write"]);
      await page.getByRole("button", { name: "Cut the last entry off a copy" }).click();
      const note = await page.getByTestId("cut-note").innerText();
      ok(
        "the cut drill needs the witness to notice",
        note.includes("still reads as intact") && note.includes("1 entry missing"),
      );

      // The real thing: the page's copied log, signed by the command in its own folder.
      const dir = mkdtempSync(join(tmpdir(), "open-board-e2e-"));
      const witness = (...args) =>
        spawnSync(
          process.execPath,
          ["--experimental-strip-types", "--no-warnings", witnessScript, ...args],
          {
            encoding: "utf8",
          },
        );
      try {
        await page.getByText("Local vault").click();
        await page.locator("aside button[aria-pressed]", { hasText: "House operator" }).click();
        const house = (await page.locator("aside details").first().innerText()).match(
          /[0-9a-f]{64}/,
        )[0];
        await page.getByRole("button", { name: "Copy public log" }).click();
        await page.getByText("Public log copied").waitFor();
        writeFileSync(
          join(dir, "log.json"),
          await page.evaluate(() => navigator.clipboard.readText()),
        );
        const key = witness("init", "--house", house, "--dir", join(dir, "w"))
          .stdout.trim()
          .split("\n")
          .at(-1);
        const signed = witness("sign", join(dir, "log.json"), "--dir", join(dir, "w")).stdout;

        await page.getByText("Check against a witness").click();
        await page.getByLabel(/^Checkpoint/).fill(signed);
        ok(
          "a checkpoint without a trusted key proves nothing",
          (await page.getByTestId("witness-status").innerText()).includes("Add the witness"),
        );
        await page.getByLabel(/^Witness public key/).fill(key);
        const status = () => page.getByTestId("chain-status").innerText();
        ok(
          "the board accepts the outside witness",
          (await status()).includes("WITNESSED TO 12"),
          await status(),
        );

        await page.getByText("Desk — post, register").click();
        await page.getByRole("button", { name: "Grant recognition" }).click();
        ok(
          "newer entries are shown as not witnessed yet",
          (await page.getByTestId("witness-status").innerText()).includes("1 newer"),
        );

        await page.evaluate(() => {
          const saved = JSON.parse(localStorage["openboard.v4"]);
          saved.log = saved.log.slice(0, 10);
          localStorage["openboard.v4"] = JSON.stringify(saved);
        });
        await page.reload({ waitUntil: "networkidle" });
        const dispute = await page.getByTestId("witness-dispute").innerText();
        ok(
          "a cut saved log is caught after a refresh",
          (await status()).includes("WITNESS DISAGREES") && dispute.includes("2 entries missing"),
          dispute,
        );
        await page.screenshot({ path: `${shots}/witness.png`, fullPage: true });
        await page.getByText("Desk — post, register").click();
        await page.getByRole("button", { name: "Grant recognition" }).click();
        ok(
          "nothing can be added to a log its witness disputes",
          (await reason(page)).includes("does not match its witness") &&
            (await status()).includes("seq 10"),
        );
        await page.getByRole("tab", { name: "Recognized" }).click();
        ok("picking a case clears the checkpoint", !(await status()).includes("WITNESS"));
        ok("no errors in the witness journey", errors.length === 0, errors.join(" | "));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }),
    guard("mobile", async () => {
      const { page, errors } = await open({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      });
      const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      ok("no sideways scroll on mobile", over <= 0 && errors.length === 0, `overflow ${over}px`);
      await page.screenshot({ path: `${shots}/mobile.png` });
    }),
  ]);
  await browser.close();
  console.log(results.join("\n"));
  process.exit(results.some((r) => r.startsWith("FAIL")) ? 1 : 0);
})();
