import { useEffect, useMemo, useState } from "react";
import { DRILL_WITNESS_KEY, HOUSE_PUBLIC_KEY, STAGES, TRANSCRIPT, type Stage } from "@/lib/board/demo";
import {
  apply,
  confirmSeat,
  fold,
  HOUSE_ID,
  preview,
  REASON_MAX,
  REASON_MIN,
  roster,
  secretLeak,
  tally,
  tamperCopy,
  verifyChain,
  type ApplyResult,
  type BoardState,
  type Command,
  type LogEntry,
  type Task,
  type Vault,
} from "@/lib/board/engine";
import { sha256 } from "@/lib/board/sha256";
import { publicKeyOf } from "@/lib/board/sign";
import {
  checkAgainstWitness,
  parseCheckpoint,
  signCheckpoint,
  type WitnessCheck,
} from "@/lib/board/witness";

const KINDS: { name: string; line: string }[] = [
  { name: "Mathematical explorer", line: "A structural identity, with a proof." },
  { name: "Scientific investigator", line: "A reproducible experiment." },
  { name: "Independent verifier", line: "Someone else’s result, run again." },
  { name: "System builder", line: "A useful instrument, tested." },
  { name: "Truth seeker", line: "An error in an accepted result, demonstrated." },
  { name: "Creative pioneer", line: "An original contribution, inspectable." },
];

function recognitionOf(status: string | undefined): string {
  switch (status) {
    case "OPEN":
      return "posted";
    case "FUNDED":
      return "reserved";
    case "CLAIMED":
      return "claimed";
    case "SUBMITTED":
      return "demonstrated";
    case "SPLIT":
      return "split";
    case "PAID":
      return "recognized";
    case "REFUNDED":
      return "returned";
    default:
      return "none";
  }
}
// v3: entries are signed, so an older saved log would read as a broken chain.
const STORAGE_KEY = "openboard.v3";
const WITNESS_STORAGE_KEY = "openboard.witness.v1";
const inputClass = "w-full border border-line bg-bg px-3 py-3 text-sm text-fg outline-none placeholder:text-muted";
const btn =
  "inline-flex min-h-11 items-center justify-center border border-line bg-raised px-4 text-sm text-fg disabled:opacity-40";
const btnBrass =
  "inline-flex min-h-11 items-center justify-center bg-brass px-4 text-sm font-medium text-brass-ink disabled:opacity-40";

type Last = { ok: boolean; reason: string };
type WitnessInput = { key: string; checkpoint: string };
type WitnessView =
  | { kind: "none" }
  | { kind: "incomplete"; text: string }
  | { kind: "checked"; result: WitnessCheck };

function readWitness(log: LogEntry[], input: WitnessInput): WitnessView {
  const key = input.key.trim();
  const text = input.checkpoint.trim();
  if (!text) return { kind: "none" };
  const checkpoint = parseCheckpoint(text);
  if (!checkpoint) return { kind: "incomplete", text: "That is not a witness checkpoint." };
  if (!key) return { kind: "incomplete", text: "Add the witness’s public key to check this." };
  return {
    kind: "checked",
    result: checkAgainstWitness(log, checkpoint, { witnessKey: key, houseKey: HOUSE_PUBLIC_KEY }),
  };
}

/** The witness signed something this log does not contain. */
function contradicts(view: WitnessView): boolean {
  if (view.kind !== "checked" || view.result.ok) return false;
  return ["cut", "rewritten", "other-log"].includes(view.result.problem);
}

function who(state: BoardState, id: string | null): string {
  if (!id) return "—";
  return state.principals.find((item) => item.id === id)?.name ?? id;
}

function say(reason: string): string {
  switch (reason) {
    case "already settled":
      return "already recognized — once is the record";
    case "escrow released exactly once":
      return "recognized exactly once";
    case "escrow refunded exactly once":
      return "reservation returned exactly once";
    case "escrow must be funded before claim":
      return "nothing is reserved yet — a claim cannot create recognition";
    case "escrow locked before work":
      return "recognition reserved before the work";
    case "escrow already locked":
      return "already reserved";
    case "insufficient test credit to fund escrow":
      return "not enough held recognition to reserve";
    case "test credit minted — not money":
      return "recognition granted — not money, not redeemable";
    case "only the house operator mints test credit":
      return "only the house operator grants recognition";
    case "mint must be 1–100 test credit":
      return "a grant must be 1–100, and it is still not money";
    case "bounty must be 1–100 test credit":
      return "the illustrative weight must be 1–100";
    default:
      return reason;
  }
}

function short(value: string | null | undefined): string {
  if (!value) return "absent";
  if (value.length < 22) return value;
  return `${value.slice(0, 8)}…${value.slice(-6)}`;
}

function sameAct(a: Command, b: Command): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function OpenBoard() {
  const opening = STAGES[0]!;
  const [stageId, setStageId] = useState(opening.id);
  const [log, setLog] = useState<LogEntry[]>(opening.log);
  const [vault, setVault] = useState<Vault>(opening.vault);
  const [seatId, setSeatId] = useState(opening.seatId);
  const [baseLen, setBaseLen] = useState(opening.log.length);
  const [preferred, setPreferred] = useState<string | null>(null);
  const [last, setLast] = useState<Last | null>(null);
  const [tried, setTried] = useState(false);
  const [tamperNote, setTamperNote] = useState<string | null>(null);
  const [copyNote, setCopyNote] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [openSeq, setOpenSeq] = useState<number | null>(null);
  const [reveal, setReveal] = useState(false);
  const [witness, setWitness] = useState<WitnessInput>({ key: "", checkpoint: "" });
  const [cutNote, setCutNote] = useState<string | null>(null);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(WITNESS_STORAGE_KEY) ?? "null") as Partial<WitnessInput> | null;
      if (typeof saved?.key === "string" && typeof saved.checkpoint === "string") {
        setWitness({ key: saved.key, checkpoint: saved.checkpoint });
      }
    } catch {
      /* no usable saved witness */
    }
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const saved = JSON.parse(raw) as {
          stageId?: string;
          log?: LogEntry[];
          vault?: Vault;
          seatId?: string;
          baseLen?: number;
        };
        if (Array.isArray(saved.log) && saved.log.every((entry) => entry && typeof entry.hash === "string")) {
          setLog(saved.log);
          setVault(saved.vault ?? {});
          if (saved.seatId) setSeatId(saved.seatId);
          if (saved.stageId) setStageId(saved.stageId);
          setBaseLen(saved.baseLen ?? saved.log.length);
        }
      }
    } catch {
      /* keep the canonical settled log */
    }
    setReady(true);
  }, []);

  useEffect(() => {
    if (!ready) return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ stageId, log, vault, seatId, baseLen }));
  }, [ready, stageId, log, vault, seatId, baseLen]);

  useEffect(() => {
    if (ready) localStorage.setItem(WITNESS_STORAGE_KEY, JSON.stringify(witness));
  }, [ready, witness]);

  const stage = STAGES.find((item) => item.id === stageId) ?? opening;
  const state = fold(log);
  const chain = verifyChain(log, HOUSE_PUBLIC_KEY);
  const witnessed = useMemo(() => readWitness(log, witness), [log, witness]);
  const disputed = contradicts(witnessed);
  const task = state.tasks.find((item) => item.id === preferred) ?? state.tasks[state.tasks.length - 1] ?? null;
  const seat = state.principals.find((item) => item.id === seatId) ?? null;
  const leaks = secretLeak(log, Object.values(vault));
  const fresh = Boolean(stage.try) && log.length === baseLen && !tried;

  function loadStage(next: Stage) {
    setStageId(next.id);
    setLog(next.log);
    setVault(next.vault);
    setSeatId(next.seatId);
    setBaseLen(next.log.length);
    setPreferred(null);
    setLast(null);
    setTried(false);
    setTamperNote(null);
    setCutNote(null);
    setCopyNote(null);
    // A case is a different log, so a checkpoint of the last one no longer applies.
    setWitness((current) => ({ ...current, checkpoint: "" }));
    setOpenSeq(null);
    setReveal(false);
  }

  function commit(cmd: Command): ApplyResult {
    if (disputed) {
      const reason = "this log does not match its witness — nothing can be added to it";
      setLast({ ok: false, reason });
      return { ok: false, reason, log, state, storeSecret: null };
    }
    const result = apply(log, cmd, vault);
    setLog(result.log);
    if (result.storeSecret) {
      setVault((current) => ({ ...current, [result.storeSecret!.id]: result.storeSecret!.secret }));
    }
    setLast({ ok: result.ok, reason: result.reason });
    setTried(true);
    setOpenSeq(result.log.length - 1);
    return result;
  }

  function drillTamper() {
    const broken = verifyChain(tamperCopy(log));
    const live = chain;
    setTamperNote(
      !live.ok
        ? `Live log already broken at seq ${live.at}.`
        : broken.ok
          ? "The copy still verified. The drill failed."
          : `Copy broke at seq ${broken.at}: ${broken.reason}. Live log untouched, chain intact.`,
    );
  }

  function drillCut() {
    if (!chain.ok) {
      setCutNote(`Live log already broken at seq ${chain.at}.`);
      return;
    }
    const copy = log.slice(0, -1);
    const alone = verifyChain(copy, HOUSE_PUBLIC_KEY);
    const checked = checkAgainstWitness(
      copy,
      signCheckpoint(log, DRILL_WITNESS_KEY, new Date().toISOString()),
      { witnessKey: publicKeyOf(DRILL_WITNESS_KEY), houseKey: HOUSE_PUBLIC_KEY },
    );
    setCutNote(
      `${alone.ok ? "On its own, the copy still reads as intact." : `The copy broke: ${alone.reason}.`} ${
        checked.ok ? "The witness saw nothing wrong. The drill failed." : `With a witness: ${checked.reason}.`
      } Live log untouched. This drill signs with a demo key from this page; a real witness keeps its own.`,
    );
  }

  const { pass, fail } = task ? tally(task) : { pass: 0, fail: 0 };
  const recomputed = task ? sha256(task.pinnedInput) : "";
  const evidence =
    !task || !task.manifestHash ? "absent" : task.manifestHash === recomputed ? "replays" : "mismatch";

  return (
    <main className="min-h-screen bg-bg text-fg">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 py-5">
        <header className="flex flex-col gap-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="text-xs tracking-wide text-muted">CANDIDATE · UNRATIFIED</p>
              <h1 className="font-display text-4xl leading-none text-balance">Open Board</h1>
            </div>
            <p
              data-testid="chain-status"
              className={`text-sm tabular-nums ${chain.ok && !disputed ? "text-brass" : "text-oxide"}`}
            >
              {!chain.ok ? `CHAIN BREAK ${chain.at}` : disputed ? "WITNESS DISAGREES" : "CHAIN INTACT"}
              {witnessed.kind === "checked" && witnessed.result.ok ? ` · WITNESSED TO ${witnessed.result.size}` : ""}
              <span className="text-muted"> · seq {log.length} · not money</span>
            </p>
          </div>
          {chain.ok ? null : (
            <p data-testid="chain-reason" className="text-sm text-oxide">
              Seq {chain.at}: {chain.reason}. Nothing after it counts, and nothing can be added. Pick a case to reload a
              good log.
            </p>
          )}
          {disputed && witnessed.kind === "checked" && !witnessed.result.ok ? (
            <p data-testid="witness-dispute" className="text-sm text-oxide">
              The witness disagrees: {witnessed.result.reason}. Nothing can be added to this log.
            </p>
          ) : null}
          <p className="max-w-3xl font-display text-lg italic leading-snug text-balance text-fg">
            Discover · Contribute · Demonstrate · Verify · Achieve.
          </p>
          <p className="max-w-3xl text-sm text-pretty text-muted">
            Recognition follows an inspectable demonstration. It is not money, not a token, and not redeemable. The
            accomplishment is the record. The number is only an illustration.
          </p>
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3" aria-label="Illustrative kinds of work">
            {KINDS.map((kind) => (
              <li key={kind.name} className="border border-line bg-surface px-3 py-2">
                <p className="text-sm text-fg">{kind.name}</p>
                <p className="text-xs text-pretty text-muted">{kind.line}</p>
              </li>
            ))}
          </ul>
          <p className="max-w-3xl text-sm text-pretty text-muted">
            These kinds are examples, not a scale. A disproof, a correction, and a reproduction count. There is no
            leaderboard. Capability is not authorization, and a claim is not a receipt.
          </p>
          <p data-testid="leak-scan" className={`text-sm ${leaks.length ? "text-oxide" : "text-muted"}`}>
            {leaks.length
              ? `Vault secret leaked into the public log (${leaks.length}).`
              : "Public log scanned — vault secrets absent. One sequence space. Rejections stay in the log."}
          </p>
        </header>

        <section className="grid grid-cols-2 gap-2 sm:grid-cols-5" aria-label="Five planes">
          <Plane k="Identity" v={`${state.principals.length} keys`} />
          <Plane k="Work" v={task?.status ?? "no task"} />
          <Plane k="Evidence" v={evidence} tone={evidence === "mismatch" ? "oxide" : evidence === "replays" ? "brass" : "fg"} />
          <Plane k="Verdict" v={task ? `${pass}–${fail}` : "—"} />
          <Plane
            k="Recognition"
            v={task ? recognitionOf(task.status) : "none"}
            tone={task?.status === "PAID" ? "brass" : "fg"}
            wide
          />
        </section>

        <div className="flex gap-2 overflow-x-auto pb-1" role="tablist" aria-label="Invariant cases">
          {STAGES.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={item.id === stage.id}
              onClick={() => loadStage(item)}
              className={`min-h-11 shrink-0 border px-3 text-sm ${
                item.id === stage.id ? "border-brass bg-brass text-brass-ink" : "border-line bg-surface text-fg"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="grid min-w-0 gap-4 lg:grid-cols-12">
          <aside className="min-w-0 lg:col-span-3">
            <h2 className="mb-2 text-xs tracking-wide text-muted">SEAT · NOT A RANKING</h2>
            <label className="mb-3 grid gap-1 text-xs text-muted lg:hidden">
              Act as
              <select
                data-testid="seat-select"
                className={inputClass}
                value={seat?.id ?? ""}
                onChange={(event) => {
                  setSeatId(event.target.value);
                  setReveal(false);
                }}
              >
                {state.principals.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} · {item.kind === "house" ? "HOUSE" : item.kind}
                  </option>
                ))}
              </select>
            </label>
            <ul className="hidden flex-col gap-2 lg:flex">
              {state.principals.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    aria-pressed={item.id === seatId}
                    onClick={() => {
                      setSeatId(item.id);
                      setReveal(false);
                    }}
                    className={`flex min-h-11 w-full items-center justify-between gap-3 border px-3 text-left text-sm ${
                      item.id === seatId ? "border-brass bg-raised" : "border-line bg-surface"
                    }`}
                  >
                    <span className="min-w-0">
                      <span className="block truncate">{item.name}</span>
                      <span className="text-xs text-muted">
                        {item.kind === "house" ? "HOUSE" : item.kind === "agent" ? "AGENT" : "HUMAN"}
                        {item.revoked ? " · LOCKOUT" : ""}
                      </span>
                    </span>
                    <span className="shrink-0 text-right">
                      <span className="block tabular-nums text-muted">{state.balances[item.id] ?? 0}</span>
                      <span className="block text-xs text-muted">held</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {seat ? (
              <details className="mt-3 border border-line bg-surface p-3">
                <summary className="min-h-11 text-sm">Local vault</summary>
                <SeatVault
                  seatId={seat.id}
                  state={state}
                  vault={vault}
                  log={log}
                  reveal={reveal}
                  onToggle={() => setReveal((value) => !value)}
                />
              </details>
            ) : null}
          </aside>

          <section className="flex min-w-0 flex-col gap-4 lg:col-span-6">
            <p className="text-sm text-pretty text-muted">{stage.blurb}</p>
            {last ? (
              <p data-testid="last-reason" aria-live="polite" className={`text-sm ${last.ok ? "text-brass" : "text-oxide"}`}>
                {last.ok ? "RECORDED" : "REFUSED"} · {say(last.reason)}
                {say(last.reason) !== last.reason ? <span className="text-muted"> · {last.reason}</span> : null}
                {stage.try && last.reason.includes(stage.try.expect) ? " · invariant held" : ""}
              </p>
            ) : null}
            <ActPanel
              stage={stage}
              fresh={fresh}
              state={state}
              task={task}
              seatId={seat?.id ?? null}
              log={log}
              vault={vault}
              onApply={commit}
              onSit={setSeatId}
            />
            {state.tasks.length > 1 ? (
              <div className="flex gap-2 overflow-x-auto">
                {state.tasks.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={item.id === task?.id}
                    onClick={() => setPreferred(item.id)}
                    className={`min-h-11 shrink-0 border px-3 text-sm ${
                      item.id === task?.id ? "border-brass text-brass" : "border-line text-muted"
                    }`}
                  >
                    {item.id} {item.status}
                  </button>
                ))}
              </div>
            ) : null}
            {task ? (
              <TaskCard task={task} state={state} recomputed={recomputed} />
            ) : (
              <p className="border border-line bg-surface p-4 text-sm text-muted">No task in this log yet.</p>
            )}
          </section>

          <aside className="min-w-0 lg:col-span-3 lg:sticky lg:top-4 lg:max-h-screen lg:overflow-y-auto">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h2 className="text-xs tracking-wide text-muted">PUBLIC LOG</h2>
              <span className="text-xs tabular-nums text-muted">{log.length}</span>
            </div>
            <div className="border border-line bg-surface">
              {[...log].reverse().map((entry) => (
                <LogRow
                  key={entry.seq}
                  entry={entry}
                  state={state}
                  open={openSeq === entry.seq}
                  onToggle={() => setOpenSeq((current) => (current === entry.seq ? null : entry.seq))}
                />
              ))}
            </div>
            <div className="mt-3 flex flex-col gap-2">
              <button type="button" className={stage.tamper ? btnBrass : btn} onClick={drillTamper}>
                Flip one byte on a copy
              </button>
              {tamperNote ? (
                <p data-testid="tamper-note" className="text-sm text-pretty text-muted">
                  {tamperNote}
                </p>
              ) : null}
              <button type="button" className={stage.tamper ? btnBrass : btn} onClick={drillCut}>
                Cut the last entry off a copy
              </button>
              {cutNote ? (
                <p data-testid="cut-note" className="text-sm text-pretty text-muted">
                  {cutNote}
                </p>
              ) : null}
              <button
                type="button"
                className={btn}
                onClick={() => {
                  navigator.clipboard
                    .writeText(JSON.stringify(log, null, 2))
                    .then(() => setCopyNote("Public log copied. Secrets are not in it."))
                    .catch(() => setCopyNote("Copy failed in this browser."));
                }}
              >
                Copy public log
              </button>
              {copyNote ? <p className="text-sm text-muted">{copyNote}</p> : null}
            </div>
            <WitnessPanel input={witness} view={witnessed} onChange={setWitness} />
          </aside>
        </div>

        <footer className="border-t border-line pt-4 text-sm text-pretty text-muted">
          Same-operator sandbox. Recognition is not money and cannot be redeemed. No custody, no witness quorum, no
          network, no leaderboard. Every act is signed with Ed25519 and replayed against the rules, but the demo keys ship with this page, so a signature here shows the mechanism, not who acted. Not a DID, not production. Switching a case
          reloads that log in this browser and clears its witness checkpoint. The weight on a challenge is illustrative.
        </footer>
      </div>
    </main>
  );
}

function WitnessPanel({
  input,
  view,
  onChange,
}: {
  input: WitnessInput;
  view: WitnessView;
  onChange: (next: WitnessInput) => void;
}) {
  const good = view.kind === "checked" && view.result.ok;
  const bad = view.kind === "incomplete" || (view.kind === "checked" && !view.result.ok);
  return (
    <section className="mt-4 border border-line bg-surface p-3" aria-label="Outside witness">
      <h2 className="text-xs tracking-wide text-muted">OUTSIDE WITNESS</h2>
      <p
        data-testid="witness-status"
        aria-live="polite"
        className={`mt-2 text-sm text-pretty ${good ? "text-brass" : bad ? "text-oxide" : "text-muted"}`}
      >
        {view.kind === "none"
          ? "No checkpoint. Without one, entries cut off the end would not show."
          : view.kind === "incomplete"
            ? view.text
            : view.result.ok
              ? `All ${view.result.size} witnessed entries are here and unchanged. ${view.result.newer} newer, not witnessed yet.`
              : `Refused: ${view.result.reason}.`}
      </p>
      <details className="mt-2">
        <summary className="min-h-11 cursor-pointer text-sm">Check against a witness</summary>
        <div className="mt-2 flex flex-col gap-3">
          <label className="grid gap-1 text-xs text-muted">
            Witness public key — get it from the witness, not from whoever gave you the log
            <input
              className={inputClass}
              value={input.key}
              spellCheck={false}
              onChange={(event) => onChange({ ...input, key: event.target.value.trim() })}
            />
          </label>
          <label className="grid gap-1 text-xs text-muted">
            Checkpoint
            <textarea
              className={`${inputClass} min-h-24`}
              value={input.checkpoint}
              spellCheck={false}
              onChange={(event) => onChange({ ...input, checkpoint: event.target.value })}
            />
          </label>
          <button type="button" className={btn} onClick={() => onChange({ key: "", checkpoint: "" })}>
            Clear witness
          </button>
        </div>
      </details>
    </section>
  );
}

function Plane({ k, v, tone = "fg", wide }: { k: string; v: string; tone?: "fg" | "brass" | "oxide"; wide?: boolean }) {
  const color = tone === "brass" ? "text-brass" : tone === "oxide" ? "text-oxide" : "text-fg";
  return (
    <div className={`border border-line bg-surface px-3 py-3 ${wide ? "col-span-2 sm:col-span-1" : ""}`}>
      <p className="text-xs tracking-wide text-muted">{k}</p>
      <p className={`mt-1 text-sm tabular-nums ${color}`}>{v}</p>
    </div>
  );
}

function SeatVault({
  seatId,
  state,
  vault,
  log,
  reveal,
  onToggle,
}: {
  seatId: string;
  state: BoardState;
  vault: Vault;
  log: LogEntry[];
  reveal: boolean;
  onToggle: () => void;
}) {
  const seat = state.principals.find((item) => item.id === seatId);
  const secret = vault[seatId];
  const sig = secret ? confirmSeat(log, seatId, secret) : null;
  if (!seat) return null;
  return (
    <div className="pt-3">
      <p className="text-xs text-muted">Public key · Ed25519</p>
      <p className="mt-1 break-all text-sm">{seat.publicKey}</p>
      {sig ? (
        <p className={`mt-2 text-sm ${sig.bad ? "text-oxide" : "text-muted"}`}>
          Public key verifies {sig.ok} signed receipt{sig.ok === 1 ? "" : "s"}
          {sig.bad ? ` · ${sig.bad} fail` : ""}.
        </p>
      ) : (
        <p className="mt-2 text-sm text-oxide">No prototype key for this seat in the local vault.</p>
      )}
      {secret ? (
        <>
          <button type="button" className={`${btn} mt-3 w-full`} onClick={onToggle}>
            {reveal ? "Hide prototype secret" : "Reveal prototype secret"}
          </button>
          {reveal ? <p className="mt-2 break-all text-sm text-fg">{secret}</p> : null}
        </>
      ) : null}
    </div>
  );
}

function TaskCard({ task, state, recomputed }: { task: Task; state: BoardState; recomputed: string }) {
  const rows = roster(task, state.principals);
  const replay = task.transcript !== null && task.rawLogHash === sha256(task.transcript);
  const paid = task.status === "PAID";
  const refunded = task.status === "REFUNDED";
  return (
    <article className="border border-line bg-surface p-4" data-testid="task-card">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="font-display text-2xl leading-tight text-balance">{task.title}</h2>
        <p data-testid="task-status" className={`shrink-0 text-sm ${paid ? "text-brass" : "text-fg"}`}>
          {recognitionOf(task.status)}
          <span className="text-muted"> · {task.status}</span>
        </p>
      </div>
      <p className="mt-3 text-sm text-pretty text-muted">{task.criteria}</p>
      <dl className="mt-4 grid gap-3 sm:grid-cols-2">
        <Fact k="Author" v={who(state, task.authorId)} />
        <Fact k="Weight" v={`${task.bounty} · illustrative`} />
        <Fact k="Reserved" v={task.escrow > 0 ? `${task.escrow} held until verification` : "nothing reserved"} />
        <Fact k="Claimant" v={who(state, task.claimerId)} />
        <Fact k="Pinned input" v={task.pinnedInput} mono />
        <Fact k="Recompute" v={task.manifestHash ? (task.manifestHash === recomputed ? "MATCH" : "MISMATCH") : "no manifest"} mono />
        <Fact k="Committed digest" v={short(task.committedDigest)} mono />
        <Fact k="Manifest" v={short(task.manifestHash)} mono />
        <Fact k="Raw log" v={task.rawLogHash ? (replay ? "replays" : "does not replay") : "absent"} />
        <Fact k="Known defects" v={task.knownDefects} />
      </dl>
      {task.transcript ? (
        <pre className="mt-4 overflow-x-auto border border-line bg-bg p-3 text-sm whitespace-pre-wrap">{task.transcript}</pre>
      ) : null}
      <h3 className="mt-4 text-xs tracking-wide text-muted">DENOMINATOR</h3>
      {rows.length === 0 ? (
        <p className="mt-2 text-sm text-muted">No verifier outside the author, the payer, the claimant, and the house.</p>
      ) : (
        <ul>
          {rows.map((item) => (
            <li key={item.id} className="flex items-center justify-between gap-3 border-t border-line py-2 text-sm">
              <span className="min-w-0">
                {item.name}
                {item.revoked ? " · revoked" : ""}
                {item.reason ? <span className="block text-pretty text-muted">{item.reason}</span> : null}
              </span>
              <span
                className={
                  item.dropped || item.vote === "NOT_RUN" || item.vote === "INCONCLUSIVE"
                    ? "text-muted"
                    : item.vote === "PASS"
                      ? "text-brass"
                      : "text-oxide"
                }
              >
                {item.vote}
                {item.dropped ? " · not counted" : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
      {paid || refunded ? (
        <p className={`mt-4 border px-3 py-3 text-sm text-pretty ${paid ? "border-brass text-fg" : "border-line text-fg"}`}>
          {paid
            ? `Recognized at seq ${task.settlementSeq}. The demonstration is the record. The weight ${task.bounty} is illustrative and was recorded once, to ${who(state, task.claimerId)}.`
            : `Returned at seq ${task.settlementSeq}. The demonstration did not hold, so the reservation went back to ${who(state, task.funderId)} once. A negative result stays in the log.`}
        </p>
      ) : null}
    </article>
  );
}

function Fact({ k, v, mono }: { k: string; v: string; mono?: boolean }) {
  return (
    <div className="min-w-0 border-t border-line pt-2">
      <dt className="text-xs text-muted">{k}</dt>
      <dd className={`mt-1 text-sm ${mono ? "break-all" : "break-words"}`}>{v}</dd>
    </div>
  );
}

function ActPanel({
  stage,
  fresh,
  state,
  task,
  seatId,
  log,
  vault,
  onApply,
  onSit,
}: {
  stage: Stage;
  fresh: boolean;
  state: BoardState;
  task: Task | null;
  seatId: string | null;
  log: LogEntry[];
  vault: Vault;
  onApply: (cmd: Command) => ApplyResult;
  onSit: (id: string) => void;
}) {
  const seat = state.principals.find((item) => item.id === seatId) ?? null;
  const ideas: { label: string; cmd: Command }[] = [];
  if (seat && task) {
    const fund: Command = { type: "FUND", actorId: seat.id, taskId: task.id };
    if (preview(log, fund, vault).ok) ideas.push({ label: `Reserve ${task.bounty} until verification`, cmd: fund });
    const claim: Command = { type: "CLAIM", actorId: seat.id, taskId: task.id };
    if (preview(log, claim, vault).ok) ideas.push({ label: "Claim the task", cmd: claim });
    const choices = ["PASS", "INCONCLUSIVE"] as const;
    for (const vote of choices) {
      const cmd: Command = { type: "VERDICT", actorId: seat.id, taskId: task.id, vote };
      if (preview(log, cmd, vault).ok) {
        ideas.push({
          label: vote === "INCONCLUSIVE" ? "Record inconclusive" : `Vote ${vote}`,
          cmd,
        });
      }
    }
  }
  const shown = ideas.filter((item) => !(fresh && stage.try && sameAct(item.cmd, stage.try.command)));
  const sampleFail: Command | null =
    seat && task
      ? { type: "VERDICT", actorId: seat.id, taskId: task.id, vote: "FAIL", reason: "x".repeat(REASON_MIN) }
      : null;
  const showFail = sampleFail !== null && preview(log, sampleFail, vault).ok;
  const showSubmit = Boolean(seat && task && task.status === "CLAIMED" && task.claimerId === seat.id && !seat.revoked);

  return (
    <div className="flex flex-col gap-3 border border-line bg-bg p-4">
      <h2 className="text-xs tracking-wide text-muted">ACT {seat ? `AS ${seat.name.toUpperCase()}` : ""}</h2>
      {fresh && stage.try ? (
        <TryButton stage={stage} state={state} seatId={seatId} onApply={onApply} onSit={onSit} />
      ) : null}
      {shown.map((item) => (
        <button key={item.label} type="button" className={btnBrass} onClick={() => onApply(item.cmd)}>
          {item.label}
        </button>
      ))}
      {showFail && seat && task ? <FailForm actorId={seat.id} task={task} onApply={onApply} /> : null}
      {showSubmit && seat && task ? <SubmitForm actorId={seat.id} task={task} onApply={onApply} /> : null}
      <details className="border-t border-line pt-3">
        <summary className="min-h-11 cursor-pointer text-sm text-fg">Desk — post, register, grant, revoke</summary>
        <div className="mt-3 flex flex-col gap-4">
          {seat && seat.id !== HOUSE_ID && !seat.revoked ? <PostForm actorId={seat.id} onApply={onApply} /> : null}
          {seat && task ? <Forced task={task} seatId={seat.id} onApply={onApply} /> : null}
          {seat?.id === HOUSE_ID ? <MintForm principals={state.principals} onApply={onApply} /> : null}
          {seat ? <RevokeForm seatId={seat.id} principals={state.principals} onApply={onApply} /> : null}
          <RegisterForm
            onApply={(cmd) => {
              const result = onApply(cmd);
              if (result.storeSecret) onSit(result.storeSecret.id);
              return result;
            }}
          />
        </div>
      </details>
    </div>
  );
}

function TryButton({
  stage,
  state,
  seatId,
  onApply,
  onSit,
}: {
  stage: Stage;
  state: BoardState;
  seatId: string | null;
  onApply: (cmd: Command) => ApplyResult;
  onSit: (id: string) => void;
}) {
  const attempt = stage.try;
  if (!attempt) return null;
  const actor = attempt.command.type === "REGISTER" ? null : attempt.command.actorId;
  const seated = !actor || actor === seatId;
  if (!seated && actor) {
    return (
      <button type="button" className={btnBrass} onClick={() => onSit(actor)}>
        Sit as {who(state, actor)}
      </button>
    );
  }
  return (
    <button type="button" data-testid="try-act" className={btnBrass} onClick={() => onApply(attempt.command)}>
      {attempt.label}
    </button>
  );
}

function Forced({
  task,
  seatId,
  onApply,
}: {
  task: Task;
  seatId: string;
  onApply: (cmd: Command) => ApplyResult;
}) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-muted">These record a refusal if the rule says no.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={btn} onClick={() => onApply({ type: "FUND", actorId: seatId, taskId: task.id })}>
          Reserve
        </button>
        <button type="button" className={btn} onClick={() => onApply({ type: "CLAIM", actorId: seatId, taskId: task.id })}>
          Claim
        </button>
        <button
          type="button"
          className={btn}
          onClick={() => onApply({ type: "VERDICT", actorId: seatId, taskId: task.id, vote: "PASS" })}
        >
          Pass
        </button>
        <button
          type="button"
          className={btn}
          onClick={() => onApply({ type: "VERDICT", actorId: seatId, taskId: task.id, vote: "FAIL" })}
        >
          Fail
        </button>
      </div>
    </div>
  );
}

function FailForm({
  actorId,
  task,
  onApply,
}: {
  actorId: string;
  task: Task;
  onApply: (cmd: Command) => ApplyResult;
}) {
  const [reason, setReason] = useState("");
  return (
    <form
      className="flex flex-col gap-3 border-t border-line pt-3"
      onSubmit={(event) => {
        event.preventDefault();
        onApply({ type: "VERDICT", actorId, taskId: task.id, vote: "FAIL", reason });
      }}
    >
      <label className="grid gap-1 text-xs text-muted">
        Reason for a fail — required when the digest matches, at least {REASON_MIN} characters, public
        <textarea
          className={`${inputClass} min-h-20`}
          maxLength={REASON_MAX}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
      </label>
      <button type="submit" className={btn}>
        Vote FAIL
      </button>
    </form>
  );
}

function SubmitForm({
  actorId,
  task,
  onApply,
}: {
  actorId: string;
  task: Task;
  onApply: (cmd: Command) => ApplyResult;
}) {
  const [transcript, setTranscript] = useState(TRANSCRIPT);
  const [manifest, setManifest] = useState("");
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        onApply({ type: "SUBMIT", actorId, taskId: task.id, transcript, manifestHash: manifest });
      }}
    >
      <label className="grid gap-1 text-xs text-muted">
        Transcript
        <textarea className={`${inputClass} min-h-24`} value={transcript} onChange={(event) => setTranscript(event.target.value)} />
      </label>
      <label className="grid gap-1 text-xs text-muted">
        Manifest hash
        <input className={inputClass} value={manifest} onChange={(event) => setManifest(event.target.value.trim())} spellCheck={false} />
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={btn} onClick={() => setManifest(sha256(task.pinnedInput))}>
          Hash the pinned input
        </button>
        <button type="button" className={btn} onClick={() => setManifest(sha256(`${task.pinnedInput}\n`))}>
          Hash the newline defect
        </button>
      </div>
      <button type="submit" className={btnBrass}>
        File evidence
      </button>
    </form>
  );
}

function PostForm({ actorId, onApply }: { actorId: string; onApply: (cmd: Command) => ApplyResult }) {
  const [title, setTitle] = useState("Second pinned digest");
  const [pinned, setPinned] = useState("ferry-ledger|v0|second-task");
  const [defects, setDefects] = useState("A trailing newline is excluded from credit.");
  const [bounty, setBounty] = useState("20");
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const amount = Number(bounty);
        onApply({
          type: "POST",
          actorId,
          title,
          pinnedInput: pinned,
          knownDefects: defects,
          bounty: Number.isInteger(amount) ? amount : 0,
        });
      }}
    >
      <p className="text-xs text-muted">Post a challenge. It cannot be claimed until recognition is reserved.</p>
      <label className="grid gap-1 text-xs text-muted">
        Title
        <input className={inputClass} value={title} onChange={(event) => setTitle(event.target.value)} />
      </label>
      <label className="grid gap-1 text-xs text-muted">
        Pinned input
        <input className={inputClass} value={pinned} onChange={(event) => setPinned(event.target.value)} spellCheck={false} />
      </label>
      <label className="grid gap-1 text-xs text-muted">
        Known defects
        <input className={inputClass} value={defects} onChange={(event) => setDefects(event.target.value)} />
      </label>
      <label className="grid gap-1 text-xs text-muted">
        Weight, illustrative
        <input className={inputClass} inputMode="numeric" value={bounty} onChange={(event) => setBounty(event.target.value)} />
      </label>
      <button type="submit" className={btn}>
        Post unreserved challenge
      </button>
    </form>
  );
}

function RegisterForm({ onApply }: { onApply: (cmd: Command) => ApplyResult }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"human" | "agent">("human");
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const secret = `proto-local-${crypto.randomUUID()}`;
        onApply({ type: "REGISTER", name, kind, secret });
      }}
    >
      <p className="text-xs text-muted">Register a key. The secret is written to this browser’s vault, not the log.</p>
      <label className="grid gap-1 text-xs text-muted">
        Name
        <input className={inputClass} value={name} onChange={(event) => setName(event.target.value)} placeholder="Verifier East" />
      </label>
      <div className="flex gap-2">
        <button type="button" className={kind === "human" ? btnBrass : btn} onClick={() => setKind("human")}>
          Human
        </button>
        <button type="button" className={kind === "agent" ? btnBrass : btn} onClick={() => setKind("agent")}>
          Agent
        </button>
      </div>
      <button type="submit" className={btn}>
        Register key
      </button>
    </form>
  );
}

function MintForm({
  principals,
  onApply,
}: {
  principals: BoardState["principals"];
  onApply: (cmd: Command) => ApplyResult;
}) {
  const targets = principals.filter((item) => item.kind !== "house" && !item.revoked);
  const [toId, setToId] = useState(targets[0]?.id ?? "");
  const selected = targets.some((item) => item.id === toId) ? toId : (targets[0]?.id ?? "");
  if (!selected) return <p className="text-sm text-muted">No key left to grant to.</p>;
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        onApply({ type: "MINT", actorId: HOUSE_ID, toId: selected, amount: 20 });
      }}
    >
      <label className="grid gap-1 text-xs text-muted">
        Grant 20 recognition to
        <select className={inputClass} value={selected} onChange={(event) => setToId(event.target.value)}>
          {targets.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className={btn}>
        Grant recognition
      </button>
    </form>
  );
}

function RevokeForm({
  seatId,
  principals,
  onApply,
}: {
  seatId: string;
  principals: BoardState["principals"];
  onApply: (cmd: Command) => ApplyResult;
}) {
  const targets =
    seatId === HOUSE_ID
      ? principals.filter((item) => item.kind !== "house" && !item.revoked)
      : principals.filter((item) => item.id === seatId && !item.revoked);
  if (targets.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-muted">Revocation is a log entry. That key locks out, its open claim goes back to others, and its votes on unsettled tasks stop counting.</p>
      {targets.map((item) => (
        <button
          key={item.id}
          type="button"
          className={btn}
          onClick={() => onApply({ type: "REVOKE", actorId: seatId, targetId: item.id })}
        >
          Revoke {item.name}
        </button>
      ))}
    </div>
  );
}

function LogRow({
  entry,
  state,
  open,
  onToggle,
}: {
  entry: LogEntry;
  state: BoardState;
  open: boolean;
  onToggle: () => void;
}) {
  const settled = entry.body.settlement === "PAID" || entry.body.settlement === "REFUNDED";
  const tone = entry.kind === "REJECT" ? "text-oxide" : settled ? "text-brass" : "text-fg";
  return (
    <div className="border-t border-line first:border-t-0">
      <button type="button" onClick={onToggle} className="grid w-full grid-cols-[2.5rem_minmax(0,1fr)] gap-2 px-3 py-3 text-left">
        <span className="text-sm tabular-nums text-muted">{String(entry.seq).padStart(2, "0")}</span>
        <span className="min-w-0">
          <span className={`text-sm ${tone}`}>{entry.kind}</span>
          <span className="text-sm text-muted"> · {who(state, entry.actorId)}</span>
          <span className="mt-1 block break-all text-xs text-muted">{short(entry.hash)}</span>
        </span>
      </button>
      {open ? (
        <dl className="grid gap-2 px-3 pb-3">
          {Object.keys(entry.body)
            .sort()
            .map((key) => (
              <div key={key} className="min-w-0">
                <dt className="text-xs text-muted">{key}</dt>
                <dd className="break-all text-sm">{String(entry.body[key])}</dd>
              </div>
            ))}
          <div>
            <dt className="text-xs text-muted">signature</dt>
            <dd className="break-all text-sm">{entry.sig ? short(entry.sig) : "none — no registered key"}</dd>
          </div>
        </dl>
      ) : null}
    </div>
  );
}

export { OpenBoard };
