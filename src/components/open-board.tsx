import { useEffect, useMemo, useState } from "react";
import {
  ActPanel,
  LogRow,
  Plane,
  RegisterForm,
  TaskCard,
  TaskTabs,
  WitnessPanel,
  type PostDraft,
} from "@/components/board-parts";
import { DRILL_WITNESS_KEY, HOUSE_PUBLIC_KEY, STAGES, TRANSCRIPT, type Stage } from "@/lib/board/demo";
import {
  apply,
  confirmSeat,
  fold,
  secretLeak,
  tally,
  tamperCopy,
  verifyChain,
  type ApplyResult,
  type BoardState,
  type Command,
  type LogEntry,
  type Vault,
} from "@/lib/board/engine";
import { sha256 } from "@/lib/board/sha256";
import { publicKeyOf } from "@/lib/board/sign";
import {
  btn,
  btnBrass,
  contradicts,
  inputClass,
  readWitness,
  recognitionOf,
  say,
  who,
  type WitnessInput,
} from "@/lib/board/view";
import { checkAgainstWitness, signCheckpoint } from "@/lib/board/witness";

const KINDS: { name: string; line: string }[] = [
  { name: "Mathematical explorer", line: "A structural identity, with a proof." },
  { name: "Scientific investigator", line: "A reproducible experiment." },
  { name: "Independent verifier", line: "Someone else’s result, run again." },
  { name: "System builder", line: "A useful instrument, tested." },
  { name: "Truth seeker", line: "An error in an accepted result, demonstrated." },
  { name: "Creative pioneer", line: "An original contribution, inspectable." },
];

// v4: the first entry says something else now, so an older saved log would read as a broken chain.
const STORAGE_KEY = "openboard.v4";
const WITNESS_STORAGE_KEY = "openboard.witness.v1";
const SAMPLE_POST: PostDraft = {
  title: "Second pinned digest",
  pinned: "ferry-ledger|v0|second-task",
  defects: "A trailing newline is excluded from credit.",
};

type Last = { ok: boolean; reason: string };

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
  const witnessed = useMemo(() => readWitness(log, witness, HOUSE_PUBLIC_KEY), [log, witness]);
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
          <p className="max-w-3xl text-sm text-pretty text-muted">
            This page is a demo: its keys are public. To act under a key only you hold, open the{" "}
            <a className="text-brass underline" href="/live">
              live board
            </a>
            .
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
              lead={
                fresh ? (
                  <TryButton stage={stage} state={state} seatId={seat?.id ?? null} onApply={commit} onSit={setSeatId} />
                ) : null
              }
              leadAct={fresh ? stage.try?.command : null}
              desk={{
                transcript: TRANSCRIPT,
                post: SAMPLE_POST,
                register: (
                  <RegisterForm
                    note="Register a key. The secret is written to this browser’s vault, not the log."
                    submit="Register key"
                    makeSecret={() => `proto-local-${crypto.randomUUID()}`}
                    onApply={(cmd) => {
                      const result = commit(cmd);
                      if (result.storeSecret) setSeatId(result.storeSecret.id);
                      return result;
                    }}
                  />
                ),
              }}
              state={state}
              task={task}
              seatId={seat?.id ?? null}
              log={log}
              vault={vault}
              onApply={commit}
            />
            <TaskTabs tasks={state.tasks} current={task} onPick={setPreferred} />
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
            <div className="mt-4">
              <WitnessPanel input={witness} view={witnessed} onChange={setWitness} />
            </div>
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

export { OpenBoard };
