import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { isKeyPage, KEY_PAGE_MARK, lockKeyPage } from "./key-page.mjs";

const sha = (text) => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;
const scripts = (html) =>
  lockKeyPage(html)
    .headers["content-security-policy"].split("; ")
    .find((rule) => rule.startsWith("script-src"));

test("only the live board is the key page", () => {
  for (const path of ["/live", "/live/", "/LIVE"]) assert.equal(isKeyPage(path), true, path);
  for (const path of ["/", "/lively", "/live/x", "/a/live", "", undefined]) {
    assert.equal(isKeyPage(path), false, String(path));
  }
});

test("allows the page's own inline scripts by content, and no others", () => {
  const html = `<html><head lang="en"><script type="module">a()</script></head><body><script class="x">\nb("$&")\n</script><script src="/app.js"></script></body></html>`;
  assert.equal(scripts(html), `script-src 'self' ${sha("a()")} ${sha('\nb("$&")\n')}`);
});

test("never falls back to allowing any script, connection or frame", () => {
  const { html, headers } = lockKeyPage("<html><head></head><body></body></html>");
  const policy = headers["content-security-policy"];
  assert.equal(scripts("<head></head>"), "script-src 'self'");
  assert.doesNotMatch(policy, /unsafe|https?:|\*/);
  for (const rule of ["default-src 'none'", "connect-src 'none'", "frame-ancestors 'none'"]) {
    assert.ok(policy.includes(rule), rule);
  }
  assert.equal(headers["cross-origin-opener-policy"], "same-origin");
  assert.equal(headers["x-frame-options"], "DENY");
  assert.ok(html.includes(`<head><meta name="${KEY_PAGE_MARK}">`));
});
