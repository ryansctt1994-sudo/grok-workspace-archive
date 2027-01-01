import { fold, verifyChain, type LogEntry } from "./engine.ts";

/**
 * Public halves of the keys that ship with the demo page. Their private halves
 * are in this repository, so anyone can sign with them and a live board must
 * not trust them. Kept as plain values so the live page carries no demo secret.
 */
const DEMO_KEYS = new Set<string>([
  "65f29d8aeef88e4b2af9c3d272c052bd42923dca801e3eb6f71797b3789c28b9",
  "5bb4dc77d2b4abd9abaf3698a5dac7e6b85fd9cac20967cbdad64e2530b30187",
  "afaafe4022b5585b305b259797f7871aa9dddb1d469726e973b7c6a3c0d88179",
  "6dd016b944ecd900ea3fab0f0f13ae8bbf4d508ef3e89e95f5829692bb22d11e",
  "8f672d7d560c0e476acc5d5f3740b166fc9f5df346966a55c065a679082779d0",
  "a8f6ace8a606184222cb92a880e58f04d534b31db859935e4875c65f8cd07500",
  "7c4940bb8c95c913d4a40d8d0b12fdb75f312f107f6c2f5c9a94399a509b8c0c",
]);

export const isDemoKey = (publicKey: string) => DEMO_KEYS.has(publicKey);

export type Incoming =
  | { kind: "same" }
  | { kind: "newer"; added: number }
  | { kind: "fork"; added: number; dropped: LogEntry[] }
  | { kind: "refused"; reason: string };

function refuse(reason: string): Incoming {
  return { kind: "refused", reason };
}

/** Read a pasted log, or null if it is not a list. Its entries are checked later. */
export function parseLog(text: string): LogEntry[] | null {
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? (value as LogEntry[]) : null;
  } catch {
    return null;
  }
}

/**
 * What another person's copy of the log means for this device. Pass an empty
 * `current` when joining. Only "newer" is safe to take without asking: it keeps
 * every entry already here.
 */
export function compareLogs(current: LogEntry[], incoming: LogEntry[], houseKey: string): Incoming {
  if (!/^[0-9a-f]{64}$/.test(houseKey)) return refuse("that is not a house public key");
  if (isDemoKey(houseKey)) return refuse("that is the demo house key, which anyone can sign with");
  const chain = verifyChain(incoming, houseKey);
  if (!chain.ok) return refuse(`the log is broken at seq ${chain.at}: ${chain.reason}`);
  const demo = fold(incoming).principals.find((item) => isDemoKey(item.publicKey));
  if (demo) return refuse(`${demo.name} uses a demo key, which anyone can sign with`);

  let shared = 0;
  while (shared < current.length && current[shared]!.hash === incoming[shared]?.hash) shared += 1;
  if (current.length > 0 && shared === 0) return refuse("this is a different board");
  if (shared === current.length) {
    const added = incoming.length - shared;
    return added === 0 ? { kind: "same" } : { kind: "newer", added };
  }
  if (shared === incoming.length) {
    return refuse(
      `this is an older copy: it has ${incoming.length} entries, yours has ${current.length}`,
    );
  }
  return { kind: "fork", added: incoming.length - shared, dropped: current.slice(shared) };
}
