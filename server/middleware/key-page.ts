/** Locks down the page that handles private keys. See scripts/key-page.mjs. */
import { isKeyPage, lockKeyPage } from "../../scripts/key-page.mjs";

interface KeyPageEvent {
  url: URL;
  req: { method: string };
}

export default async function keyPageMiddleware(
  event: KeyPageEvent,
  next: () => unknown | Promise<unknown>,
): Promise<unknown> {
  const result = await next();
  if (
    !isKeyPage(event.url.pathname) ||
    !(result instanceof Response) ||
    !result.body ||
    !String(result.headers.get("content-type") ?? "").includes("text/html") ||
    result.headers.get("content-encoding")
  ) {
    return result;
  }
  const locked = lockKeyPage(await result.text());
  const headers = new Headers(result.headers);
  headers.delete("content-length");
  for (const [name, value] of Object.entries(locked.headers)) headers.set(name, value);
  return new Response(locked.html, {
    status: result.status,
    statusText: result.statusText,
    headers,
  });
}
