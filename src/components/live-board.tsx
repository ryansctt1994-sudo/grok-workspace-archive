import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActPanel,
  LogRow,
  RegisterForm,
  TaskCard,
  TaskTabs,
  WitnessPanel,
} from "@/components/board-parts";
import { KeyPanel, TwoStep } from "@/components/key-panel";
import { EMPTY_DEVICE, readDevice, type Device } from "@/lib/board/device";
import {
  apply,
  fold,
  genesisEntry,
  preview,
  verifyChain,
  type ApplyResult,
  type Command,
  type LogEntry,
  type Vault,
} from "@/lib/board/engine";
import { sha256 } from "@/lib/board/sha256";
import { compareLogs, parseLog } from "@/lib/board/sync";
import { btn, btnBrass, contradicts, inputClass, readWitness, say, who } from "@/lib/board/view";
import { download } from "@/lib/download";

const STORAGE_KEY = "openboard.live.v1";
const KEY_PAGE_MARK = "openboard-key-page"; // set by scripts/key-page.mjs

type Note = { ok: boolean; text: string };
type Fork = { log: LogEntry[]; added: number; dropped: LogEntry[] };

/** Why this copy of the page must not touch keys, or null if it may. */
function unsafe(): string | null {
  if (!document.querySelector(`meta[name="${KEY_PAGE_MARK}"]`)) {
    return "This page was opened without its protection against outside scripts.";
  }
  if (window.top !== window) return "This page is inside another page.";
  if (!window.isSecureContext) return "This address is not secure. Use https.";
  return null;
}

export function LiveBoard() {
  const [view, setView] = useState<"loading" | "ready" | "damaged" | { unsafe: string }>("loading");

  useEffect(() => {
    const reason = unsafe();
    if (reason) setView({ unsafe: reason });
    else setView(readDevice(localStorage.getItem(STORAGE_KEY)) ? "ready" : "damaged");
  }, []);

  return (
    <main className="min-h-screen bg-bg text-fg">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 py-5">
        <header>
          <p className="text-xs tracking-wide text-muted">LIVE · YOUR OWN KEY</p>
          <h1 className="font-display text-4xl leading-none text-balance">Open Board</h1>
          <p className="mt-3 max-w-3xl text-sm text-pretty text-muted">
            Each person acts from their own device, under a key only they hold. You pass the log to
            each other, and every copy is checked before it is taken. Recognition is not money. To
            see how the rules work first, try the{" "}
            <a className="text-brass underline" href="/">
              demo
            </a>
            .
          </p>
        </header>
        {view === "loading" ? <p className="text-sm text-muted">Checking this page…</p> : null}
        {view === "ready" ? <Live /> : null}
        {view === "damaged" ? (
          <section className="flex flex-col items-start gap-3 border border-oxide p-4">
            <p data-testid="damaged" className="text-sm text-pretty text-oxide">
              What this browser saved for the live board cannot be read. Nothing has been changed.
            </p>
            <TwoStep
              label="Start over on this device"
              warning="This removes the saved key and log from this browser. You will need your key backup file."
              confirm="Remove them"
              onConfirm={() => {
                localStorage.removeItem(STORAGE_KEY);
                setView("ready");
              }}
            />
          </section>
        ) : null}
        {typeof view === "object" ? (
          <section className="flex flex-col items-start gap-3 border border-oxide p-4">
            <p data-testid="keys-off" className="text-sm text-pretty text-oxide">
              Keys are turned off here. {view.unsafe}
            </p>
            <a className="text-sm text-brass underline" href="/live" target="_top">
              Open the live board on its own
            </a>
            <p className="text-sm text-pretty text-muted">
              If this keeps showing, you are probably on the development server, which has no
              protection. Use the built app.
            </p>
          </section>
        ) : null}
      </div>
    </main>
  );
}

function Live() {
  const saved = useRef(localStorage.getItem(STORAGE_KEY));
  const [device, setDevice] = useState<Device>(() => readDevice(saved.current) ?? EMPTY_DEVICE);
  const [open, setOpen] = useState<{ publicKey: string; secret: string } | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [fork, setFork] = useState<Fork | null>(null);
  const [preferred, setPreferred] = useState<string | null>(null);
  const [openSeq, setOpenSeq] = useState<number | null>(null);

  const { key, houseKey, log } = device;
  const onBoard = log.length > 0;
  const state = useMemo(() => fold(log), [log]);
  const chain = useMemo(() => verifyChain(log, houseKey), [log, houseKey]);
  const witnessed = useMemo(
    () => readWitness(log, device.witness, houseKey),
    [log, device.witness, houseKey],
  );
  const disputed = contradicts(witnessed);
  const secret = key && open?.publicKey === key.publicKey ? open.secret : null;
  const canAct = secret !== null && device.backedUp;
  const me = state.principals.find((item) => item.publicKey === key?.publicKey) ?? null;
  const vault: Vault = me && canAct ? { [me.id]: secret } : {};
  const task = state.tasks.find((item) => item.id === preferred) ?? state.tasks.at(-1) ?? null;

  /** Save, then show. Two open tabs must not overwrite each other's entries. */
  function save(next: Device): boolean {
    try {
      const current = localStorage.getItem(STORAGE_KEY);
      if (current !== saved.current) {
        saved.current = current;
        setDevice(readDevice(current) ?? EMPTY_DEVICE);
        setFork(null);
        setNote({
          ok: false,
          text: "The board changed in another tab, so nothing was done. Here it is now; try again.",
        });
        return false;
      }
      const text = JSON.stringify(next);
      localStorage.setItem(STORAGE_KEY, text);
      saved.current = text;
      setDevice(next);
      return true;
    } catch {
      setNote({ ok: false, text: "This browser could not save that, so nothing was done." });
      return false;
    }
  }

  function commit(cmd: Command): ApplyResult {
    const refuse = (reason: string): ApplyResult => {
      setNote({ ok: false, text: `NOT RECORDED · ${say(reason)}` });
      return { ok: false, reason, log, state, storeSecret: null };
    };
    if (!canAct) return refuse("unlock and back up your key first");
    if (!chain.ok) return refuse("this log is broken — take in a good copy first");
    if (disputed) return refuse("this log does not match its witness — nothing can be added to it");
    if (cmd.type === "REGISTER") {
      // Nobody signs a refused registration, so it would only be noise in the log.
      const check = preview(log, cmd, vault);
      if (!check.ok) return refuse(check.reason);
    }
    const result = apply(log, cmd, vault);
    if (save({ ...device, log: result.log })) {
      setNote({
        ok: result.ok,
        text: `${result.ok ? "RECORDED" : "REFUSED, AND LOGGED"} · ${say(result.reason)}`,
      });
      setOpenSeq(result.log.length - 1);
      setFork(null);
    }
    return result;
  }

  function start() {
    if (!key || !secret || !canAct) return;
    const first = genesisEntry(secret, new Date().toISOString());
    if (save({ ...device, houseKey: key.publicKey, log: [first] })) {
      setNote({ ok: true, text: "Your board has started. You are its house operator." });
    }
  }

  /** Take in someone's copy. Returns whether it was taken. */
  function receive(text: string, from: string): boolean {
    setFork(null);
    const incoming = parseLog(text);
    if (!incoming) {
      setNote({ ok: false, text: "That is not a board log." });
      return false;
    }
    // Only the part of our own copy that still checks out is worth protecting.
    const ours = chain.ok ? log : log.slice(0, chain.at);
    const result = compareLogs(ours, incoming, from);
    if (result.kind === "refused") {
      setNote({ ok: false, text: `NOT TAKEN · ${result.reason}` });
      return false;
    }
    if (contradicts(readWitness(incoming, device.witness, from))) {
      setNote({ ok: false, text: "NOT TAKEN · that copy does not match your witness checkpoint" });
      return false;
    }
    if (result.kind === "fork") {
      setFork({ log: incoming, added: result.added, dropped: result.dropped });
      setNote(null);
      return false;
    }
    if (result.kind === "same" && chain.ok) {
      setNote({ ok: true, text: "You already have this copy." });
      return true;
    }
    const count = result.kind === "newer" ? result.added : 0;
    if (!save({ ...device, houseKey: from, log: incoming })) return false;
    setNote({
      ok: true,
      text: onBoard
        ? `Taken: ${count} new ${count === 1 ? "entry" : "entries"}.`
        : `Joined. All ${incoming.length} entries check out.`,
    });
    return true;
  }

  return (
    <>
      {note ? (
        <p
          data-testid="note"
          aria-live="polite"
          className={`text-sm text-pretty ${note.ok ? "text-brass" : "text-oxide"}`}
        >
          {note.text}
        </p>
      ) : null}
      <div className="grid min-w-0 gap-4 lg:grid-cols-12">
        <aside className="flex min-w-0 flex-col gap-4 lg:col-span-4">
          <KeyPanel
            file={key}
            unlocked={secret !== null}
            backedUp={device.backedUp}
            onKey={(file, opened, restored) => {
              if (save({ ...device, key: file, backedUp: restored })) {
                setOpen({ publicKey: file.publicKey, secret: opened });
                setNote({
                  ok: true,
                  text: restored ? "Key restored." : "Key created. Now save its backup.",
                });
              }
            }}
            onOpen={(opened) => key && setOpen({ publicKey: key.publicKey, secret: opened })}
            onLock={() => setOpen(null)}
            onBackup={() => save({ ...device, backedUp: true })}
            onRemove={() => {
              if (save({ ...device, key: null, backedUp: false })) setOpen(null);
            }}
          />
          {onBoard ? (
            <WitnessPanel
              input={device.witness}
              view={witnessed}
              onChange={(witness) => save({ ...device, witness })}
            />
          ) : null}
        </aside>

        {!onBoard ? (
          <section className="flex min-w-0 flex-col gap-4 lg:col-span-8">
            <JoinBoard onJoin={receive} />
            <div className="flex flex-col items-start gap-3 border border-line bg-surface p-4">
              <h2 className="text-xs tracking-wide text-muted">START A BOARD</h2>
              <p className="text-sm text-pretty text-muted">
                You become its house operator: you grant recognition and can lock keys out, but you
                cannot author, claim, or verify.
              </p>
              <button type="button" className={btn} disabled={!canAct} onClick={start}>
                Start a board with my key
              </button>
              {canAct ? null : (
                <p className="text-sm text-muted">Create, back up, and unlock your key first.</p>
              )}
            </div>
          </section>
        ) : (
          <>
            <section className="flex min-w-0 flex-col gap-4 lg:col-span-5">
              <div className="border border-line bg-surface p-4">
                <p
                  data-testid="chain-status"
                  className={`text-sm tabular-nums ${chain.ok && !disputed ? "text-brass" : "text-oxide"}`}
                >
                  {!chain.ok
                    ? `CHAIN BREAK ${chain.at}`
                    : disputed
                      ? "WITNESS DISAGREES"
                      : "CHAIN INTACT"}
                  {witnessed.kind === "checked" && witnessed.result.ok
                    ? ` · WITNESSED TO ${witnessed.result.size}`
                    : ""}
                  <span className="text-muted"> · seq {log.length} · not money</span>
                </p>
                {!chain.ok ? (
                  <p className="mt-2 text-sm text-oxide">
                    Seq {chain.at}: {chain.reason}. Nothing can be added. Take in a good copy from
                    someone else.
                  </p>
                ) : null}
                <p data-testid="my-seat" className="mt-2 text-sm text-muted">
                  {me
                    ? `You are ${me.name}${me.revoked ? ", and this key is locked out" : ""}. You hold ${state.balances[me.id] ?? 0}.`
                    : "You have no seat on this board."}
                </p>
                <ul className="mt-3 flex flex-col gap-1" aria-label="Seats">
                  {state.principals.map((item) => (
                    <li key={item.id} className="flex justify-between gap-3 text-sm">
                      <span className="min-w-0 truncate">
                        {item.name}
                        <span className="text-muted">
                          {" "}
                          · {item.kind}
                          {item.revoked ? " · locked out" : ""}
                        </span>
                      </span>
                      <span className="tabular-nums text-muted">
                        {state.balances[item.id] ?? 0}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>

              {!canAct ? (
                <p className="border border-line bg-bg p-4 text-sm text-muted">
                  {key
                    ? "Unlock and back up your key to act."
                    : "Create a key to take a seat. You can read without one."}
                </p>
              ) : me ? (
                <ActPanel
                  state={state}
                  task={task}
                  seatId={me.id}
                  log={log}
                  vault={vault}
                  onApply={commit}
                />
              ) : (
                <div className="border border-line bg-bg p-4">
                  <RegisterForm
                    note="Take a seat. Your name and public key go in the log for good; your private key does not."
                    submit="Take a seat"
                    makeSecret={() => secret}
                    onApply={commit}
                  />
                </div>
              )}
              <TaskTabs tasks={state.tasks} current={task} onPick={setPreferred} />
              {task ? (
                <TaskCard task={task} state={state} recomputed={sha256(task.pinnedInput)} />
              ) : (
                <p className="border border-line bg-surface p-4 text-sm text-muted">
                  No task in this log yet.
                </p>
              )}
            </section>

            <aside className="flex min-w-0 flex-col gap-4 lg:col-span-3">
              <Exchange
                log={log}
                houseKey={houseKey}
                isHouse={me?.kind === "house"}
                fork={fork}
                nameOf={(id) => who(state, id)}
                onReceive={(text) => receive(text, houseKey)}
                onTakeFork={() => {
                  if (fork && save({ ...device, log: fork.log })) {
                    setNote({
                      ok: true,
                      text: `Taken. ${fork.dropped.length} of your entries were dropped.`,
                    });
                    setFork(null);
                  }
                }}
                onLeave={() => {
                  const witness = { ...device.witness, checkpoint: "" };
                  if (save({ ...device, houseKey: "", log: [], witness })) setNote(null);
                }}
              />
              <div>
                <h2 className="mb-2 text-xs tracking-wide text-muted">PUBLIC LOG</h2>
                <div className="border border-line bg-surface">
                  {[...log].reverse().map((entry) => (
                    <LogRow
                      key={entry.seq}
                      entry={entry}
                      state={state}
                      open={openSeq === entry.seq}
                      onToggle={() =>
                        setOpenSeq((current) => (current === entry.seq ? null : entry.seq))
                      }
                    />
                  ))}
                </div>
              </div>
            </aside>
          </>
        )}
      </div>
      <footer className="border-t border-line pt-4 text-sm text-pretty text-muted">
        A signature shows which key acted, not who was holding it, and one person can make several
        keys. Whoever hosts this page could change its code, so use a copy you trust.
      </footer>
    </>
  );
}

function JoinBoard({ onJoin }: { onJoin: (text: string, houseKey: string) => boolean }) {
  const [house, setHouse] = useState("");
  const [text, setText] = useState("");
  return (
    <form
      className="flex flex-col gap-3 border border-line bg-surface p-4"
      aria-label="Join a board"
      onSubmit={(event) => {
        event.preventDefault();
        onJoin(text, house);
      }}
    >
      <h2 className="text-xs tracking-wide text-muted">JOIN A BOARD</h2>
      <label className="grid gap-1 text-xs text-muted">
        House public key — get it straight from the house operator
        <input
          className={inputClass}
          value={house}
          spellCheck={false}
          onChange={(event) => setHouse(event.target.value.trim())}
        />
      </label>
      <label className="grid gap-1 text-xs text-muted">
        The board’s log
        <textarea
          className={`${inputClass} min-h-24`}
          value={text}
          spellCheck={false}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <button type="submit" className={btnBrass}>
        Check and join
      </button>
    </form>
  );
}

function Exchange({
  log,
  houseKey,
  isHouse,
  fork,
  nameOf,
  onReceive,
  onTakeFork,
  onLeave,
}: {
  log: LogEntry[];
  houseKey: string;
  isHouse: boolean;
  fork: Fork | null;
  nameOf: (id: string) => string;
  onReceive: (text: string) => boolean;
  onTakeFork: () => void;
  onLeave: () => void;
}) {
  const [text, setText] = useState("");
  const [copied, setCopied] = useState<string | null>(null);
  const copy = JSON.stringify(log, null, 2);
  return (
    <section
      className="flex flex-col gap-3 border border-line bg-surface p-4"
      aria-label="Pass the log on"
    >
      <h2 className="text-xs tracking-wide text-muted">PASS THE LOG ON</h2>
      <p className="text-sm text-pretty text-muted">
        After you act, send the log to the others. Take turns: act on the newest copy.
      </p>
      <button
        type="button"
        className={btn}
        onClick={() => {
          navigator.clipboard
            .writeText(copy)
            .then(() => setCopied(`Copied, ${log.length} entries. No private key is in it.`))
            .catch(() => setCopied("This browser would not copy. Download it instead."));
        }}
      >
        Copy public log
      </button>
      <button
        type="button"
        className={btn}
        onClick={() => download(`open-board-log-${log.length}.json`, `${copy}\n`)}
      >
        Download log
      </button>
      {copied ? <p className="text-sm text-muted">{copied}</p> : null}
      <form
        className="flex flex-col gap-3 border-t border-line pt-3"
        aria-label="Take in a copy"
        onSubmit={(event) => {
          event.preventDefault();
          if (onReceive(text)) setText("");
        }}
      >
        <label className="grid gap-1 text-xs text-muted">
          Someone else’s newer copy
          <textarea
            className={`${inputClass} min-h-24`}
            value={text}
            spellCheck={false}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        <button type="submit" className={btnBrass}>
          Check and take it
        </button>
      </form>
      {fork ? (
        <div data-testid="fork" className="flex flex-col gap-3 border border-oxide p-3">
          <p className="text-sm text-pretty">
            You both added entries at the same point, so only one copy can go on. Theirs is valid
            and adds {fork.added}. Taking it drops these from yours:
          </p>
          <ul className="text-sm text-muted">
            {fork.dropped.map((entry) => (
              <li key={entry.seq}>
                {entry.seq} {entry.kind} · {nameOf(entry.actorId)}
              </li>
            ))}
          </ul>
          <TwoStep
            label="Take their copy"
            warning="Agree on this with the others first. Your dropped entries have to be done again."
            confirm="Drop mine and take theirs"
            onConfirm={onTakeFork}
          />
        </div>
      ) : null}
      <div className="border-t border-line pt-3">
        <p className="text-xs text-muted">
          House public key{isHouse ? " — yours; give it to people directly" : ""}
        </p>
        <p data-testid="house-key" className="mt-1 break-all text-sm">
          {houseKey}
        </p>
      </div>
      <TwoStep
        label="Leave this board"
        warning="This removes the log from this device. If nobody else has it, download it first."
        confirm="Leave it"
        onConfirm={onLeave}
      />
    </section>
  );
}
