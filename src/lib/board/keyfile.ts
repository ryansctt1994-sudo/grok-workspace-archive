import { bytesToHex, hexToBytes } from "@noble/curves/utils.js";
import { publicKeyOf } from "./sign.ts";

/**
 * A private key as it is kept on a device: sealed with a passphrase, so the
 * browser's storage and the backup file never hold the key itself. There is no
 * way back in without the passphrase.
 */
export const KEYFILE_VERSION = "openboard-key-v1";
export const PASSPHRASE_MIN = 12;
const ITERATIONS = 600_000;
/** An edited file may not weaken the sealing, or hang the page. */
const ITERATIONS_MAX = 5_000_000;

export type KeyFile = {
  v: typeof KEYFILE_VERSION;
  publicKey: string;
  iterations: number;
  salt: string;
  iv: string;
  sealed: string;
};

const utf8 = (text: string) => new TextEncoder().encode(text);

/** A new private key from the device's own random source. */
export function newSecret(): string {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
}

async function sealingKey(
  passphrase: string,
  salt: string,
  iterations: number,
): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey(
    "raw",
    utf8(passphrase.normalize("NFKC")),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: hexToBytes(salt) as BufferSource, iterations },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** The readable fields are sealed in too, so changing one makes the file unusable. */
function gcm(file: Omit<KeyFile, "sealed">): AesGcmParams {
  const { v, publicKey, iterations, salt, iv } = file;
  return {
    name: "AES-GCM",
    iv: hexToBytes(iv) as BufferSource,
    additionalData: utf8(JSON.stringify([v, publicKey, iterations, salt])),
  };
}

export async function sealKey(secret: string, passphrase: string): Promise<KeyFile> {
  if (passphrase.length < PASSPHRASE_MIN) throw new Error("passphrase too short");
  const open = {
    v: KEYFILE_VERSION,
    publicKey: publicKeyOf(secret),
    iterations: ITERATIONS,
    salt: bytesToHex(crypto.getRandomValues(new Uint8Array(16))),
    iv: bytesToHex(crypto.getRandomValues(new Uint8Array(12))),
  } as const;
  const key = await sealingKey(passphrase, open.salt, open.iterations);
  const sealed = await crypto.subtle.encrypt(gcm(open), key, utf8(secret));
  return { ...open, sealed: bytesToHex(new Uint8Array(sealed)) };
}

/** The private key, or null for a wrong passphrase or an edited file. */
export async function openKey(file: KeyFile, passphrase: string): Promise<string | null> {
  try {
    const key = await sealingKey(passphrase, file.salt, file.iterations);
    const secret = await crypto.subtle.decrypt(
      gcm(file),
      key,
      hexToBytes(file.sealed) as BufferSource,
    );
    return new TextDecoder().decode(secret);
  } catch {
    return null;
  }
}

/** Read a saved or uploaded key file, or null if it is not one. */
export function parseKeyFile(text: string): KeyFile | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { v, publicKey, iterations, salt, iv, sealed } = value as Record<string, unknown>;
  const hex = (item: unknown, size: RegExp) => typeof item === "string" && size.test(item);
  if (v !== KEYFILE_VERSION) return null;
  if (!hex(publicKey, /^[0-9a-f]{64}$/) || !hex(sealed, /^([0-9a-f]{2})+$/)) return null;
  if (!hex(salt, /^[0-9a-f]{32}$/) || !hex(iv, /^[0-9a-f]{24}$/)) return null;
  const rounds = Number.isSafeInteger(iterations) ? (iterations as number) : 0;
  if (rounds < ITERATIONS || rounds > ITERATIONS_MAX) return null;
  return { v, publicKey, iterations, salt, iv, sealed } as KeyFile;
}
