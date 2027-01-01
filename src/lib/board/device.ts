import { type LogEntry } from "./engine.ts";
import { parseKeyFile, type KeyFile } from "./keyfile.ts";

/** What the live board keeps in this browser. The key is only ever here sealed. */
export type Device = {
  key: KeyFile | null;
  backedUp: boolean;
  houseKey: string;
  log: LogEntry[];
  witness: { key: string; checkpoint: string };
};

export const EMPTY_DEVICE: Device = {
  key: null,
  backedUp: false,
  houseKey: "",
  log: [],
  witness: { key: "", checkpoint: "" },
};

/** Null means something is saved but cannot be read, so it must not be overwritten unasked. */
export function readDevice(raw: string | null): Device | null {
  if (raw === null) return EMPTY_DEVICE;
  try {
    const { key, backedUp, houseKey, log, witness } = JSON.parse(raw) as Device;
    const file = key === null ? null : parseKeyFile(JSON.stringify(key));
    const texts = [houseKey, witness.key, witness.checkpoint];
    if (key !== null && file === null) return null;
    if (!Array.isArray(log) || texts.some((text) => typeof text !== "string")) return null;
    return {
      key: file,
      backedUp: backedUp === true,
      houseKey,
      log,
      witness: { key: witness.key, checkpoint: witness.checkpoint },
    };
  } catch {
    return null;
  }
}
