import { useState, type FormEvent } from "react";
import {
  newSecret,
  openKey,
  parseKeyFile,
  PASSPHRASE_MIN,
  sealKey,
  type KeyFile,
} from "@/lib/board/keyfile";
import { btn, btnBrass, inputClass } from "@/lib/board/view";
import { download } from "@/lib/download";

/** For what cannot be undone: the first press only asks. */
export function TwoStep({
  label,
  warning,
  confirm,
  onConfirm,
}: {
  label: string;
  warning: string;
  confirm: string;
  onConfirm: () => void;
}) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button type="button" className={btn} onClick={() => setAsking(true)}>
        {label}
      </button>
    );
  }
  return (
    <div
      role="alertdialog"
      aria-label={label}
      className="flex flex-col gap-3 border border-oxide p-3"
    >
      <p className="text-sm text-pretty text-oxide">{warning}</p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={btn}
          onClick={() => {
            setAsking(false);
            onConfirm();
          }}
        >
          {confirm}
        </button>
        <button type="button" className={btnBrass} onClick={() => setAsking(false)}>
          Keep it
        </button>
      </div>
    </div>
  );
}

function Passphrase({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
}) {
  return (
    <label className="grid gap-1 text-xs text-muted">
      {label}
      <input
        type="password"
        autoComplete="off"
        className={inputClass}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

/** Runs one slow step at a time and shows why it did not work. */
function useStep() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const run = (step: () => Promise<string | null>) => async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      setProblem(await step());
    } catch {
      setProblem("This browser could not do that.");
    } finally {
      setBusy(false);
    }
  };
  const note = problem ? (
    <p role="alert" className="text-sm text-oxide">
      {problem}
    </p>
  ) : null;
  return { busy, run, note };
}

function CreateKey({ onKey }: { onKey: (file: KeyFile, secret: string) => void }) {
  const [first, setFirst] = useState("");
  const [second, setSecond] = useState("");
  const { busy, run, note } = useStep();
  const create = run(async () => {
    if (first.length < PASSPHRASE_MIN) return `Use at least ${PASSPHRASE_MIN} characters.`;
    if (first !== second) return "The two passphrases are different.";
    const secret = newSecret();
    onKey(await sealKey(secret, first), secret);
    return null;
  });
  return (
    <form className="flex flex-col gap-3" onSubmit={create} aria-label="Create a key">
      <p className="text-sm text-pretty text-muted">
        Your key is made on this device and never leaves it unlocked. The passphrase cannot be
        reset, by anyone.
      </p>
      <Passphrase
        label={`New passphrase, at least ${PASSPHRASE_MIN} characters`}
        value={first}
        onChange={setFirst}
      />
      <Passphrase label="Same passphrase again" value={second} onChange={setSecond} />
      <button type="submit" className={btnBrass} disabled={busy}>
        {busy ? "Making your key…" : "Create my key"}
      </button>
      {note}
    </form>
  );
}

function RestoreKey({ onKey }: { onKey: (file: KeyFile, secret: string) => void }) {
  const [chosen, setChosen] = useState<File | null>(null);
  const [passphrase, setPassphrase] = useState("");
  const { busy, run, note } = useStep();
  const restore = run(async () => {
    const file = chosen ? parseKeyFile(await chosen.text()) : null;
    if (!file) return "Choose your key backup file.";
    const secret = await openKey(file, passphrase);
    if (!secret) return "That passphrase does not open this file.";
    onKey(file, secret);
    return null;
  });
  return (
    <form className="flex flex-col gap-3 pt-3" onSubmit={restore} aria-label="Restore a key">
      <label className="grid gap-1 text-xs text-muted">
        Key backup file
        <input
          type="file"
          accept=".json,application/json"
          className={inputClass}
          onChange={(event) => setChosen(event.target.files?.[0] ?? null)}
        />
      </label>
      <Passphrase label="Its passphrase" value={passphrase} onChange={setPassphrase} />
      <button type="submit" className={btn} disabled={busy}>
        {busy ? "Opening…" : "Restore my key"}
      </button>
      {note}
    </form>
  );
}

function UnlockKey({ file, onOpen }: { file: KeyFile; onOpen: (secret: string) => void }) {
  const [passphrase, setPassphrase] = useState("");
  const { busy, run, note } = useStep();
  const unlock = run(async () => {
    const secret = await openKey(file, passphrase);
    if (!secret) return "That passphrase does not open your key.";
    onOpen(secret);
    return null;
  });
  return (
    <form className="flex flex-col gap-3" onSubmit={unlock} aria-label="Unlock your key">
      <p className="text-sm text-muted">Locked. You can read the board; unlock to act on it.</p>
      <Passphrase label="Passphrase" value={passphrase} onChange={setPassphrase} />
      <button type="submit" className={btnBrass} disabled={busy}>
        {busy ? "Unlocking…" : "Unlock"}
      </button>
      {note}
    </form>
  );
}

export function KeyPanel({
  file,
  unlocked,
  backedUp,
  onKey,
  onOpen,
  onLock,
  onBackup,
  onRemove,
}: {
  file: KeyFile | null;
  unlocked: boolean;
  backedUp: boolean;
  onKey: (file: KeyFile, secret: string, restored: boolean) => void;
  onOpen: (secret: string) => void;
  onLock: () => void;
  onBackup: () => void;
  onRemove: () => void;
}) {
  const backup = () => {
    if (!file) return;
    download(
      `open-board-key-${file.publicKey.slice(0, 8)}.json`,
      `${JSON.stringify(file, null, 2)}\n`,
    );
    onBackup();
  };
  return (
    <section
      className="flex flex-col gap-3 border border-line bg-surface p-4"
      aria-label="Your key"
    >
      <h2 className="text-xs tracking-wide text-muted">YOUR KEY</h2>
      {!file ? (
        <>
          <CreateKey onKey={(made, secret) => onKey(made, secret, false)} />
          <details className="border-t border-line pt-3">
            <summary className="min-h-11 cursor-pointer text-sm">I have a key backup</summary>
            <RestoreKey onKey={(made, secret) => onKey(made, secret, true)} />
          </details>
        </>
      ) : (
        <>
          <div>
            <p className="text-xs text-muted">Public key — safe to share</p>
            <p data-testid="my-key" className="mt-1 break-all text-sm">
              {file.publicKey}
            </p>
          </div>
          {unlocked ? (
            <button type="button" className={btn} onClick={onLock}>
              Lock
            </button>
          ) : (
            <UnlockKey file={file} onOpen={onOpen} />
          )}
          {backedUp ? null : (
            <p data-testid="backup-first" className="text-sm text-pretty text-oxide">
              No backup yet. Save one before you use this key: without it, losing this browser’s
              data loses the key for good.
            </p>
          )}
          <button type="button" className={backedUp ? btn : btnBrass} onClick={backup}>
            Download key backup
          </button>
          <TwoStep
            label="Remove key from this device"
            warning="You will need the backup file and its passphrase to use this key again."
            confirm="Remove the key"
            onConfirm={onRemove}
          />
        </>
      )}
    </section>
  );
}
