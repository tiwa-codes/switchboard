"use client";

import type { Issue, NodeData, Weekday } from "@switchboard/engine";
import { KINDS } from "@/lib/flow-ui";

const ZONES = ["Africa/Lagos", "Africa/Accra", "Africa/Nairobi", "Africa/Johannesburg", "Africa/Cairo", "Europe/London", "UTC"];
const DAYS = ["S", "M", "T", "W", "T", "F", "S"];
const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "*", "#"];

interface Props {
  nodeId: string;
  data: NodeData;
  issues: Issue[];
  onChange: (data: NodeData) => void;
  onDelete: () => void;
}

export function Inspector({ nodeId, data, issues, onChange, onDelete }: Props) {
  const meta = KINDS[data.kind];
  const set = <T extends NodeData>(patch: Partial<T>) => onChange({ ...data, ...patch } as NodeData);

  return (
    <div className="space-y-4 p-3" data-testid="inspector">
      <div className="flex items-center gap-2">
        <span className="grid size-7 place-items-center rounded-md text-sm font-semibold text-void" style={{ background: meta.color }}>
          {meta.glyph}
        </span>
        <div className="min-w-0">
          <p className="text-sm font-semibold">{meta.label}</p>
          <p className="truncate font-mono text-[10px] text-faint">{nodeId}</p>
        </div>
        {data.kind !== "start" && (
          <button onClick={onDelete} className="btn ml-auto !px-2 hover:!border-alert hover:!text-alert" aria-label="Delete node">
            Delete
          </button>
        )}
      </div>

      {issues.length > 0 && (
        <ul className="space-y-1">
          {issues.map((i, n) => (
            <li
              key={n}
              className={`rounded px-2 py-1 font-mono text-[10.5px] leading-snug ${
                i.severity === "error" ? "bg-alert/10 text-alert" : "bg-signal/10 text-signal"
              }`}
            >
              {i.message}
            </li>
          ))}
        </ul>
      )}

      {data.kind === "start" && <p className="text-sm text-dim">Every call enters here. Connect it to the first thing callers hear.</p>}

      {data.kind === "say" && (
        <Field label="Message" hint="Use {{variable}} to read back collected digits.">
          <textarea className="field min-h-24" value={data.text} onChange={(e) => set({ text: e.target.value })} />
        </Field>
      )}

      {data.kind === "menu" && (
        <>
          <Field label="Prompt">
            <textarea className="field min-h-20" value={data.prompt} onChange={(e) => set({ prompt: e.target.value })} />
          </Field>
          <Field label="Options">
            <div className="space-y-1.5">
              {data.options.map((o, i) => (
                <div key={i} className="flex gap-1.5">
                  <select
                    className="field !w-14"
                    value={o.digit}
                    aria-label="Key"
                    onChange={(e) => set({ options: data.options.map((x, j) => (j === i ? { ...x, digit: e.target.value } : x)) })}
                  >
                    {KEYS.map((k) => (
                      <option key={k}>{k}</option>
                    ))}
                  </select>
                  <input
                    className="field"
                    value={o.label}
                    aria-label="Option label"
                    onChange={(e) => set({ options: data.options.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })}
                  />
                  <button
                    className="btn !px-2"
                    aria-label="Remove option"
                    onClick={() => set({ options: data.options.filter((_, j) => j !== i) })}
                  >
                    ×
                  </button>
                </div>
              ))}
              <button
                className="btn w-full"
                onClick={() => {
                  const used = new Set(data.options.map((o) => o.digit));
                  const digit = KEYS.find((k) => !used.has(k)) ?? "9";
                  set({ options: [...data.options, { digit, label: "New option" }] });
                }}
              >
                Add option
              </button>
            </div>
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Num label="Timeout (s)" value={data.timeoutSeconds} onChange={(v) => set({ timeoutSeconds: v })} />
            <Num label="Attempts" value={data.maxAttempts} onChange={(v) => set({ maxAttempts: v })} />
          </div>
        </>
      )}

      {data.kind === "collect" && (
        <>
          <Field label="Prompt">
            <textarea className="field min-h-20" value={data.prompt} onChange={(e) => set({ prompt: e.target.value })} />
          </Field>
          <Field label="Save as variable">
            <input className="field" value={data.variable} onChange={(e) => set({ variable: e.target.value })} />
          </Field>
          <div className="grid grid-cols-3 gap-2">
            <Num label="Min" value={data.minDigits} onChange={(v) => set({ minDigits: v })} />
            <Num label="Max" value={data.maxDigits} onChange={(v) => set({ maxDigits: v })} />
            <Num label="Timeout" value={data.timeoutSeconds} onChange={(v) => set({ timeoutSeconds: v })} />
          </div>
        </>
      )}

      {data.kind === "hours" && (
        <>
          <Field label="Open days">
            <div className="flex gap-1">
              {DAYS.map((d, i) => {
                const on = data.hours.days.includes(i as Weekday);
                return (
                  <button
                    key={i}
                    aria-pressed={on}
                    onClick={() =>
                      set({
                        hours: {
                          ...data.hours,
                          days: on ? data.hours.days.filter((x) => x !== i) : [...data.hours.days, i as Weekday].sort(),
                        },
                      })
                    }
                    className={`size-8 rounded font-mono text-xs transition ${on ? "bg-wrap/20 text-wrap" : "bg-deck text-faint"}`}
                  >
                    {d}
                  </button>
                );
              })}
            </div>
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Opens">
              <input type="time" className="field" value={data.hours.open} onChange={(e) => set({ hours: { ...data.hours, open: e.target.value } })} />
            </Field>
            <Field label="Closes">
              <input type="time" className="field" value={data.hours.close} onChange={(e) => set({ hours: { ...data.hours, close: e.target.value } })} />
            </Field>
          </div>
          <Field label="Time zone">
            <select className="field" value={data.hours.timeZone} onChange={(e) => set({ hours: { ...data.hours, timeZone: e.target.value } })}>
              {ZONES.map((z) => (
                <option key={z}>{z}</option>
              ))}
            </select>
          </Field>
        </>
      )}

      {data.kind === "lookup" && (
        <>
          <Field label="Data source" hint="The demo knows customers (by phone) and meters (by meter number).">
            <input className="field" value={data.source} onChange={(e) => set({ source: e.target.value })} list="sources" />
            <datalist id="sources">
              <option value="customers" />
              <option value="meters" />
            </datalist>
          </Field>
          <Field label="Look up the value of" hint="caller is the caller's number; or any collected variable.">
            <input className="field" value={data.key} onChange={(e) => set({ key: e.target.value })} />
          </Field>
          <Field label="Save fields as" hint={`Fields come back as {{${data.saveAs}_name}} and so on.`}>
            <input className="field" value={data.saveAs} onChange={(e) => set({ saveAs: e.target.value })} />
          </Field>
        </>
      )}

      {data.kind === "queue" && (
        <>
          <Field label="Queue" hint="The live floor runs tokens, outages and general.">
            <input className="field" value={data.queue} onChange={(e) => set({ queue: e.target.value })} list="queues" />
            <datalist id="queues">
              <option value="tokens" />
              <option value="outages" />
              <option value="general" />
            </datalist>
          </Field>
          <Field label="Hold message">
            <textarea className="field min-h-16" value={data.holdMessage} onChange={(e) => set({ holdMessage: e.target.value })} />
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Num label="Max wait (s)" value={data.maxWaitSeconds} onChange={(v) => set({ maxWaitSeconds: v })} />
            <Num label="Priority" value={data.priority} onChange={(v) => set({ priority: v })} />
          </div>
        </>
      )}

      {data.kind === "voicemail" && (
        <>
          <Field label="Prompt">
            <textarea className="field min-h-20" value={data.prompt} onChange={(e) => set({ prompt: e.target.value })} />
          </Field>
          <Num label="Max length (s)" value={data.maxSeconds} onChange={(v) => set({ maxSeconds: v })} />
        </>
      )}

      {data.kind === "transfer" && (
        <>
          <Field label="Number">
            <input className="field" value={data.to} onChange={(e) => set({ to: e.target.value })} />
          </Field>
          <Field label="Announcement">
            <input className="field" value={data.announce} onChange={(e) => set({ announce: e.target.value })} />
          </Field>
        </>
      )}

      {data.kind === "hangup" && (
        <Field label="Goodbye message">
          <input className="field" value={data.message} onChange={(e) => set({ message: e.target.value })} />
        </Field>
      )}
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="block font-mono text-[10px] text-faint">{hint}</span>}
    </label>
  );
}

function Num({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <Field label={label}>
      <input
        type="number"
        className="field"
        value={Number.isFinite(value) ? value : 0}
        onChange={(e) => onChange(Math.round(Number(e.target.value)))}
      />
    </Field>
  );
}
