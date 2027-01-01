import { ed25519 } from "@noble/curves/ed25519.js";
import { bytesToHex, hexToBytes } from "@noble/curves/utils.js";
import { sha256 } from "./sha256.ts";

const utf8ToBytes = (text: string) => new TextEncoder().encode(text);

/** The Ed25519 seed is a digest of the vault secret, so a secret can be any text. */
function seedOf(secret: string): Uint8Array {
  return hexToBytes(sha256(JSON.stringify(["openboard-ed25519-seed-v1", secret])));
}

export function publicKeyOf(secret: string): string {
  return bytesToHex(ed25519.getPublicKey(seedOf(secret)));
}

export function signText(text: string, secret: string): string {
  return bytesToHex(ed25519.sign(utf8ToBytes(text), seedOf(secret)));
}

/** False for a bad signature and for a key or signature that is not one. */
export function verifyText(text: string, signature: string, publicKey: string): boolean {
  try {
    return ed25519.verify(hexToBytes(signature), utf8ToBytes(text), hexToBytes(publicKey), {
      zip215: false,
    });
  } catch {
    return false;
  }
}
