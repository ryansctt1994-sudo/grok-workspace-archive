import { useState, type ReactNode } from "react";
import {
  HOUSE_ID,
  preview,
  REASON_MAX,
  REASON_MIN,
  roster,
  type ApplyResult,
  type BoardState,
  type Command,
  type LogEntry,
  type Task,
  type Vault,
} from "@/lib/board/engine";
import { sha256 } from "@/lib/board/sha256";
import {
  btn,
  btnBrass,
  inputClass,
  recognitionOf,
  sameAct,
  short,
  who,
  type WitnessInput,
  type WitnessView,
} from "@/lib/board/view";

export function WitnessPanel({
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
    <section className="border border-line bg-surface p-4" aria-label="Outside witness">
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
          <button
            type="button"
            className={btn}
            onClick={() => onChange({ key: "", checkpoint: "" })}
          >
            Clear witness
          </button>
        </div>
      </details>
    </section>
  );
}

export function Plane({
  k,
  v,
  tone = "fg",
  wide,
}: {
  k: string;
  v: string;
  tone?: "fg" | "brass" | "oxide";
  wide?: boolean;
}) {
  const color = tone === "brass" ? "text-brass" : tone === "oxide" ? "text-oxide" : "text-fg";
  return (
    <div
      className={`border border-line bg-surface px-3 py-3 ${wide ? "col-span-2 sm:col-span-1" : ""}`}
    >
      <p className="text-xs tracking-wide text-muted">{k}</p>
      <p className={`mt-1 text-sm tabular-nums ${color}`}>{v}</p>
    </div>
  );
}

export function TaskTabs({
  tasks,
  current,
  onPick,
}: {
  tasks: Task[];
  current: Task | null;
  onPick: (id: string) => void;
}) {
  if (tasks.length < 2) return null;
  return (
    <div className="flex gap-2 overflow-x-auto">
      {tasks.map((item) => (
        <button
          key={item.id}
          type="button"
          aria-pressed={item.id === current?.id}
          onClick={() => onPick(item.id)}
          className={`min-h-11 shrink-0 border px-3 text-sm ${
            item.id === current?.id ? "border-brass text-brass" : "border-line text-muted"
          }`}
        >
          {item.id} {item.status}
        </button>
      ))}
    </div>
  );
}

export function TaskCard({
  task,
  state,
  recomputed,
}: {
  task: Task;
  state: BoardState;
  recomputed: string;
}) {
  const rows = roster(task, state.principals);
  const replay = task.transcript !== null && task.rawLogHash === sha256(task.transcript);
  const paid = task.status === "PAID";
  const refunded = task.status === "REFUNDED";
  return (
    <article className="border border-line bg-surface p-4" data-testid="task-card">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="font-display text-2xl leading-tight text-balance">{task.title}</h2>
        <p
          data-testid="task-status"
          className={`shrink-0 text-sm ${paid ? "text-brass" : "text-fg"}`}
        >
          {recognitionOf(task.status)}
          <span className="text-muted"> · {task.status}</span>
        </p>
      </div>
      <p className="mt-3 text-sm text-pretty text-muted">{task.criteria}</p>
      <dl className="mt-4 grid gap-3 sm:grid-cols-2">
        <Fact k="Author" v={who(state, task.authorId)} />
        <Fact k="Weight" v={`${task.bounty} · illustrative`} />
        <Fact
          k="Reserved"
          v={task.escrow > 0 ? `${task.escrow} held until verification` : "nothing reserved"}
        />
        <Fact k="Claimant" v={who(state, task.claimerId)} />
        <Fact k="Pinned input" v={task.pinnedInput} mono />
        <Fact
          k="Recompute"
          v={
            task.manifestHash
              ? task.manifestHash === recomputed
                ? "MATCH"
                : "MISMATCH"
              : "no manifest"
          }
          mono
        />
        <Fact k="Committed digest" v={short(task.committedDigest)} mono />
        <Fact k="Manifest" v={short(task.manifestHash)} mono />
        <Fact
          k="Raw log"
          v={task.rawLogHash ? (replay ? "replays" : "does not replay") : "absent"}
        />
        <Fact k="Known defects" v={task.knownDefects} />
      </dl>
      {task.transcript ? (
        <pre className="mt-4 overflow-x-auto border border-line bg-bg p-3 text-sm whitespace-pre-wrap">
          {task.transcript}
        </pre>
      ) : null}
      <h3 className="mt-4 text-xs tracking-wide text-muted">DENOMINATOR</h3>
      {rows.length === 0 ? (
        <p className="mt-2 text-sm text-muted">
          No verifier outside the author, the payer, the claimant, and the house.
        </p>
      ) : (
        <ul>
          {rows.map((item) => (
            <li
              key={item.id}
              className="flex items-center justify-between gap-3 border-t border-line py-2 text-sm"
            >
              <span className="min-w-0">
                {item.name}
                {item.revoked ? " · revoked" : ""}
                {item.reason ? (
                  <span className="block text-pretty text-muted">{item.reason}</span>
                ) : null}
              </span>
              <span
                className={
                  item.vote === "NOT_RUN" || item.vote === "INCONCLUSIVE"
                    ? "text-muted"
                    : item.vote === "PASS"
                      ? "text-brass"
                      : "text-oxide"
                }
              >
                {item.vote}
                {item.revoked && item.vote !== "NOT_RUN" ? " · still counts" : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
      {paid || refunded ? (
        <p
          className={`mt-4 border px-3 py-3 text-sm text-pretty ${paid ? "border-brass text-fg" : "border-line text-fg"}`}
        >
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

export function ActPanel({
  lead,
  leadAct,
  desk,
  state,
  task,
  seatId,
  log,
  vault,
  onApply,
}: {
  /** An act offered above the others, and the command it stands for. */
  lead?: ReactNode;
  leadAct?: Command | null;
  /** What the demo adds: refusals on purpose, a sample post, extra keys. */
  desk?: { transcript: string; post: PostDraft; register: ReactNode };
  state: BoardState;
  task: Task | null;
  seatId: string | null;
  log: LogEntry[];
  vault: Vault;
  onApply: (cmd: Command) => ApplyResult;
}) {
  const seat = state.principals.find((item) => item.id === seatId) ?? null;
  const ideas: { label: string; cmd: Command }[] = [];
  if (seat && task) {
    const fund: Command = { type: "FUND", actorId: seat.id, taskId: task.id };
    if (preview(log, fund, vault).ok)
      ideas.push({ label: `Reserve ${task.bounty} until verification`, cmd: fund });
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
  const shown = ideas.filter((item) => !(leadAct && sameAct(item.cmd, leadAct)));
  const sampleFail: Command | null =
    seat && task
      ? {
          type: "VERDICT",
          actorId: seat.id,
          taskId: task.id,
          vote: "FAIL",
          reason: "x".repeat(REASON_MIN),
        }
      : null;
  const showFail = sampleFail !== null && preview(log, sampleFail, vault).ok;
  const showSubmit = Boolean(
    seat && task && task.status === "CLAIMED" && task.claimerId === seat.id && !seat.revoked,
  );

  return (
    <div className="flex flex-col gap-3 border border-line bg-bg p-4">
      <h2 className="text-xs tracking-wide text-muted">
        ACT {seat ? `AS ${seat.name.toUpperCase()}` : ""}
      </h2>
      {lead}
      {shown.map((item) => (
        <button
          key={item.label}
          type="button"
          className={btnBrass}
          onClick={() => onApply(item.cmd)}
        >
          {item.label}
        </button>
      ))}
      {showFail && seat && task ? (
        <FailForm actorId={seat.id} task={task} onApply={onApply} />
      ) : null}
      {showSubmit && seat && task ? (
        <SubmitForm actorId={seat.id} task={task} sample={desk?.transcript} onApply={onApply} />
      ) : null}
      <details className="border-t border-line pt-3">
        <summary className="min-h-11 cursor-pointer text-sm text-fg">
          {desk ? "Desk — post, register, grant, revoke" : "Desk — post, grant, revoke"}
        </summary>
        <div className="mt-3 flex flex-col gap-4">
          {seat && seat.id !== HOUSE_ID && !seat.revoked ? (
            <PostForm actorId={seat.id} sample={desk?.post} onApply={onApply} />
          ) : null}
          {desk && seat && task ? <Forced task={task} seatId={seat.id} onApply={onApply} /> : null}
          {seat?.id === HOUSE_ID ? (
            <MintForm principals={state.principals} onApply={onApply} />
          ) : null}
          {seat ? (
            <RevokeForm seatId={seat.id} principals={state.principals} onApply={onApply} />
          ) : null}
          {desk?.register}
        </div>
      </details>
    </div>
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
        <button
          type="button"
          className={btn}
          onClick={() => onApply({ type: "FUND", actorId: seatId, taskId: task.id })}
        >
          Reserve
        </button>
        <button
          type="button"
          className={btn}
          onClick={() => onApply({ type: "CLAIM", actorId: seatId, taskId: task.id })}
        >
          Claim
        </button>
        <button
          type="button"
          className={btn}
          onClick={() =>
            onApply({ type: "VERDICT", actorId: seatId, taskId: task.id, vote: "PASS" })
          }
        >
          Pass
        </button>
        <button
          type="button"
          className={btn}
          onClick={() =>
            onApply({ type: "VERDICT", actorId: seatId, taskId: task.id, vote: "FAIL" })
          }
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
        Reason for a fail — required when the digest matches, at least {REASON_MIN} characters,
        public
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
  sample,
  onApply,
}: {
  actorId: string;
  task: Task;
  sample?: string;
  onApply: (cmd: Command) => ApplyResult;
}) {
  const [transcript, setTranscript] = useState(sample ?? "");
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
        <textarea
          className={`${inputClass} min-h-24`}
          value={transcript}
          onChange={(event) => setTranscript(event.target.value)}
        />
      </label>
      <label className="grid gap-1 text-xs text-muted">
        Manifest hash
        <input
          className={inputClass}
          value={manifest}
          onChange={(event) => setManifest(event.target.value.trim())}
          spellCheck={false}
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={btn} onClick={() => setManifest(sha256(task.pinnedInput))}>
          Hash the pinned input
        </button>
        {sample === undefined ? null : (
          <button
            type="button"
            className={btn}
            onClick={() => setManifest(sha256(`${task.pinnedInput}\n`))}
          >
            Hash the newline defect
          </button>
        )}
      </div>
      <button type="submit" className={btnBrass}>
        File evidence
      </button>
    </form>
  );
}

export type PostDraft = { title: string; pinned: string; defects: string };

function PostForm({
  actorId,
  sample,
  onApply,
}: {
  actorId: string;
  sample?: PostDraft;
  onApply: (cmd: Command) => ApplyResult;
}) {
  const [title, setTitle] = useState(sample?.title ?? "");
  const [pinned, setPinned] = useState(sample?.pinned ?? "");
  const [defects, setDefects] = useState(sample?.defects ?? "");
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
      <p className="text-xs text-muted">
        Post a challenge. It cannot be claimed until recognition is reserved.
      </p>
      <label className="grid gap-1 text-xs text-muted">
        Title
        <input
          className={inputClass}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
      </label>
      <label className="grid gap-1 text-xs text-muted">
        Pinned input
        <input
          className={inputClass}
          value={pinned}
          onChange={(event) => setPinned(event.target.value)}
          spellCheck={false}
        />
      </label>
      <label className="grid gap-1 text-xs text-muted">
        Known defects
        <input
          className={inputClass}
          value={defects}
          onChange={(event) => setDefects(event.target.value)}
        />
      </label>
      <label className="grid gap-1 text-xs text-muted">
        Weight, illustrative
        <input
          className={inputClass}
          inputMode="numeric"
          value={bounty}
          onChange={(event) => setBounty(event.target.value)}
        />
      </label>
      <button type="submit" className={btn}>
        Post unreserved challenge
      </button>
    </form>
  );
}

export function RegisterForm({
  note,
  submit,
  makeSecret,
  onApply,
}: {
  note: string;
  submit: string;
  makeSecret: () => string;
  onApply: (cmd: Command) => ApplyResult;
}) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"human" | "agent">("human");
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        onApply({ type: "REGISTER", name, kind, secret: makeSecret() });
      }}
    >
      <p className="text-xs text-muted">{note}</p>
      <label className="grid gap-1 text-xs text-muted">
        Name
        <input
          className={inputClass}
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Verifier East"
        />
      </label>
      <div className="flex gap-2">
        <button
          type="button"
          className={kind === "human" ? btnBrass : btn}
          onClick={() => setKind("human")}
        >
          Human
        </button>
        <button
          type="button"
          className={kind === "agent" ? btnBrass : btn}
          onClick={() => setKind("agent")}
        >
          Agent
        </button>
      </div>
      <button type="submit" className={btn}>
        {submit}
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
        <select
          className={inputClass}
          value={selected}
          onChange={(event) => setToId(event.target.value)}
        >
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
      <p className="text-xs text-muted">
        Revocation is a log entry. That key locks out and its open claim goes back to others. Votes
        it has already cast still count.
      </p>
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

export function LogRow({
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
      <button
        type="button"
        onClick={onToggle}
        className="grid w-full grid-cols-[2.5rem_minmax(0,1fr)] gap-2 px-3 py-3 text-left"
      >
        <span className="text-sm tabular-nums text-muted">
          {String(entry.seq).padStart(2, "0")}
        </span>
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
            <dd className="break-all text-sm">
              {entry.sig ? short(entry.sig) : "none — no registered key"}
            </dd>
          </div>
        </dl>
      ) : null}
    </div>
  );
}
