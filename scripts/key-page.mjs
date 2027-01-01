/**
 * The page that handles private keys runs only this app's own code. Any other
 * script on it could read a key while it is unlocked, so the platform's banner
 * script is left out and the browser is told to refuse everything else.
 *
 * The page looks for KEY_PAGE_MARK and will not touch keys without it, so a
 * path or a host that misses this protection is useless rather than unsafe.
 */
import { createHash } from "node:crypto";

export const KEY_PAGE_MARK = "openboard-key-page";

/** @param {unknown} pathname */
export function isKeyPage(pathname) {
  return /^\/live\/?$/i.test(String(pathname ?? ""));
}

/**
 * Mark the document, and allow exactly the scripts it was served with.
 * @param {string} html
 * @returns {{ html: string, headers: Record<string, string> }}
 */
export function lockKeyPage(html) {
  const marked = html.replace(/<head\b[^>]*>/i, (tag) => `${tag}<meta name="${KEY_PAGE_MARK}">`);
  const inline = [...marked.matchAll(/<script\b(?![^>]*\ssrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi)];
  const hashes = inline.map(
    ([, code]) => `'sha256-${createHash("sha256").update(String(code)).digest("base64")}'`,
  );
  const policy = [
    "default-src 'none'",
    ["script-src 'self'", ...new Set(hashes)].join(" "),
    "style-src 'self'",
    "font-src 'self' data:",
    "img-src 'self' data:",
    "manifest-src 'self'",
    "connect-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
  return {
    html: marked,
    headers: {
      "content-security-policy": policy,
      // The demo page shares this origin and does load the platform script.
      // These stop it from holding a handle to, or framing, this page.
      "cross-origin-opener-policy": "same-origin",
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  };
}
