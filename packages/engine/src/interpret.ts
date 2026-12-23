import type { CompiledFlow, CompiledNode } from "./compile";
import { isOpen } from "./schedule";

/** Something that happened to the call from outside the flow. */
export type CallInput =
  | { type: "digits"; digits: string }
  | { type: "timeout" }
  | { type: "agent_answered"; agent: string }
  | { type: "queue_overflow" }
  | { type: "caller_hangup" }
  | { type: "lookup_result"; found: boolean; fields?: Record<string, string> };

/** What the telephony layer should do next. Provider adapters render these. */
export type Action =
  | { type: "say"; text: string }
  | {
      type: "gather";
      prompt: string;
      minDigits: number;
      maxDigits: number;
      timeoutSeconds: number;
      finishOnKey?: string;
    }
  | { type: "enqueue"; queue: string; holdMessage: string; maxWaitSeconds: number; priority: number }
  | { type: "record"; prompt: string; maxSeconds: number }
  | { type: "dial"; to: string; announce: string }
  | { type: "hangup" }
  /** Ask the host to fetch data. Never sent to the phone network; see resolveLookups(). */
  | { type: "lookup"; source: string; key: string; value: string };

export type SessionStatus = "awaiting_input" | "awaiting_lookup" | "queued" | "connected" | "ended";

export type EndReason = "hangup" | "transfer" | "voicemail" | "connected" | "caller_hangup";

export interface CallSession {
  callId: string;
  flowId: string;
  caller: string;
  /** The node the call is parked on. */
  nodeId: string;
  status: SessionStatus;
  /** Failed attempts on the current menu or collect node. */
  attempts: number;
  vars: Record<string, string>;
  endReason?: EndReason;
  agent?: string;
}

/** One hop through the flow, used to animate the canvas and to log the call. */
export interface TraceStep {
  nodeId: string;
  /** Port the call left through, if it left. */
  via?: string;
  note: string;
}

export interface StepResult {
  session: CallSession;
  actions: Action[];
  trace: TraceStep[];
}

export class FlowError extends Error {}

/** Hard ceiling on instant hops per input. The compiler already rejects silent loops. */
const MAX_HOPS = 64;

export function startCall(
  flow: CompiledFlow,
  opts: { callId: string; caller: string; now?: Date },
): StepResult {
  const session: CallSession = {
    callId: opts.callId,
    flowId: flow.id,
    caller: opts.caller,
    nodeId: flow.startId,
    status: "awaiting_input",
    attempts: 0,
    vars: { caller: opts.caller },
  };
  return run(flow, session, flow.startId, [], [], opts.now ?? new Date());
}

export function advance(
  flow: CompiledFlow,
  current: CallSession,
  input: CallInput,
  opts: { now?: Date } = {},
): StepResult {
  const now = opts.now ?? new Date();
  if (current.status === "ended" || current.status === "connected") {
    throw new FlowError(`Call ${current.callId} is ${current.status} and cannot take more input.`);
  }
  const session: CallSession = { ...current, vars: { ...current.vars } };
  const node = nodeAt(flow, session.nodeId);
  const actions: Action[] = [];
  const trace: TraceStep[] = [];

  if (input.type === "caller_hangup") {
    trace.push({ nodeId: node.id, note: "Caller hung up" });
    return { session: end(session, "caller_hangup"), actions, trace };
  }

  switch (node.data.kind) {
    case "menu": {
      const d = node.data;
      if (input.type === "digits") {
        const key = input.digits.slice(0, 1);
        const option = d.options.find((o) => o.digit === key);
        if (option) {
          const port = `digit:${key}`;
          trace.push({ nodeId: node.id, via: port, note: `Pressed ${key}: ${option.label}` });
          session.attempts = 0;
          return run(flow, session, node.next[port]!, actions, trace, now);
        }
        return retry(flow, session, node, actions, trace, now, `Pressed ${key || "nothing"}, not an option`);
      }
      if (input.type === "timeout") return retry(flow, session, node, actions, trace, now, "No key pressed");
      break;
    }
    case "collect": {
      const d = node.data;
      if (input.type === "digits") {
        const digits = input.digits.replace(/#$/, "");
        const valid = /^[0-9]+$/.test(digits) && digits.length >= d.minDigits && digits.length <= d.maxDigits;
        if (valid) {
          session.vars[d.variable] = digits;
          session.attempts = 0;
          trace.push({ nodeId: node.id, via: "next", note: `Collected ${d.variable} = ${digits}` });
          return run(flow, session, node.next.next!, actions, trace, now);
        }
        return retry(flow, session, node, actions, trace, now, `"${digits}" is not ${d.minDigits} to ${d.maxDigits} digits`);
      }
      if (input.type === "timeout") return retry(flow, session, node, actions, trace, now, "No digits entered");
      break;
    }
    case "lookup": {
      if (input.type === "lookup_result") {
        const d = node.data;
        const port = input.found ? "found" : "not_found";
        if (input.found) {
          for (const [field, value] of Object.entries(input.fields ?? {})) {
            if (/^[a-zA-Z][a-zA-Z0-9]*$/.test(field)) session.vars[`${d.saveAs}_${field}`] = String(value);
          }
        }
        trace.push({ nodeId: node.id, via: port, note: input.found ? `Found ${d.source} record` : `No ${d.source} record` });
        return run(flow, session, node.next[port]!, actions, trace, now);
      }
      break;
    }
    case "queue": {
      if (input.type === "agent_answered") {
        trace.push({ nodeId: node.id, note: `Connected to ${input.agent}` });
        session.agent = input.agent;
        session.status = "connected";
        session.endReason = "connected";
        return { session, actions, trace };
      }
      if (input.type === "queue_overflow") {
        trace.push({ nodeId: node.id, via: "overflow", note: "Waited too long, overflowing" });
        return run(flow, session, node.next.overflow!, actions, trace, now);
      }
      break;
    }
    default:
      break;
  }
  throw new FlowError(`A ${node.data.kind} node cannot handle a ${input.type} input.`);
}

function retry(
  flow: CompiledFlow,
  session: CallSession,
  node: CompiledNode,
  actions: Action[],
  trace: TraceStep[],
  now: Date,
  why: string,
): StepResult {
  const max = node.data.kind === "menu" ? node.data.maxAttempts : 3;
  session.attempts += 1;
  if (session.attempts >= max) {
    trace.push({ nodeId: node.id, via: "fallback", note: `${why}. Out of attempts` });
    session.attempts = 0;
    return run(flow, session, node.next.fallback!, actions, trace, now);
  }
  trace.push({ nodeId: node.id, note: `${why}. Attempt ${session.attempts + 1} of ${max}` });
  actions.push({ type: "say", text: "Sorry, I didn't get that." });
  return park(session, node, actions, trace);
}

/** Walk instant nodes until the call waits or ends. */
function run(
  flow: CompiledFlow,
  session: CallSession,
  fromId: string,
  actions: Action[],
  trace: TraceStep[],
  now: Date,
): StepResult {
  let id = fromId;
  for (let hop = 0; hop < MAX_HOPS; hop++) {
    const node = nodeAt(flow, id);
    const d = node.data;
    switch (d.kind) {
      case "start":
        trace.push({ nodeId: id, via: "next", note: "Call answered" });
        id = node.next.next!;
        continue;
      case "say": {
        const text = interpolate(d.text, session.vars);
        actions.push({ type: "say", text });
        trace.push({ nodeId: id, via: "next", note: `Said "${text}"` });
        id = node.next.next!;
        continue;
      }
      case "hours": {
        const port = isOpen(d.hours, now) ? "open" : "closed";
        trace.push({ nodeId: id, via: port, note: port === "open" ? "Within opening hours" : "Outside opening hours" });
        id = node.next[port]!;
        continue;
      }
      case "menu":
      case "collect":
        return park(session, node, actions, trace);
      case "lookup": {
        const value = session.vars[d.key] ?? "";
        actions.push({ type: "lookup", source: d.source, key: d.key, value });
        trace.push({ nodeId: id, note: `Looking up ${d.key} in ${d.source}` });
        session.nodeId = id;
        session.status = "awaiting_lookup";
        return { session, actions, trace };
      }
      case "queue":
        actions.push({
          type: "enqueue",
          queue: d.queue,
          holdMessage: interpolate(d.holdMessage, session.vars),
          maxWaitSeconds: d.maxWaitSeconds,
          priority: d.priority,
        });
        trace.push({ nodeId: id, note: `Joined the ${d.queue} queue` });
        session.nodeId = id;
        session.status = "queued";
        return { session, actions, trace };
      case "voicemail":
        actions.push({ type: "record", prompt: interpolate(d.prompt, session.vars), maxSeconds: d.maxSeconds });
        trace.push({ nodeId: id, note: "Recording voicemail" });
        session.nodeId = id;
        return { session: end(session, "voicemail"), actions, trace };
      case "transfer":
        actions.push({ type: "dial", to: d.to, announce: interpolate(d.announce, session.vars) });
        trace.push({ nodeId: id, note: `Transferred to ${d.to}` });
        session.nodeId = id;
        return { session: end(session, "transfer"), actions, trace };
      case "hangup":
        if (d.message.trim()) actions.push({ type: "say", text: interpolate(d.message, session.vars) });
        actions.push({ type: "hangup" });
        trace.push({ nodeId: id, note: "Hung up" });
        session.nodeId = id;
        return { session: end(session, "hangup"), actions, trace };
    }
  }
  throw new FlowError(`Call ${session.callId} made more than ${MAX_HOPS} hops without waiting.`);
}

function park(session: CallSession, node: CompiledNode, actions: Action[], trace: TraceStep[]): StepResult {
  const d = node.data;
  if (d.kind === "menu") {
    const prompt = interpolate(d.prompt, session.vars);
    actions.push({ type: "gather", prompt, minDigits: 1, maxDigits: 1, timeoutSeconds: d.timeoutSeconds });
    trace.push({ nodeId: node.id, note: "Waiting for a key" });
  } else if (d.kind === "collect") {
    actions.push({
      type: "gather",
      prompt: interpolate(d.prompt, session.vars),
      minDigits: d.minDigits,
      maxDigits: d.maxDigits,
      timeoutSeconds: d.timeoutSeconds,
      finishOnKey: "#",
    });
    trace.push({ nodeId: node.id, note: `Waiting for ${d.variable}` });
  }
  session.nodeId = node.id;
  session.status = "awaiting_input";
  return { session, actions, trace };
}

function end(session: CallSession, reason: EndReason): CallSession {
  session.status = "ended";
  session.endReason = reason;
  return session;
}

function nodeAt(flow: CompiledFlow, id: string): CompiledNode {
  const node = flow.nodes[id];
  if (!node) throw new FlowError(`Unknown node ${id}`);
  return node;
}

export type LookupFn = (source: string, value: string) => Promise<Record<string, string> | null>;

/**
 * Run any lookups a step asked for and continue the call, merging all the
 * actions and hops into one result. The engine stays pure: the host decides
 * how a source is queried (a database, an HTTP API, a fixture in tests).
 */
export async function resolveLookups(
  flow: CompiledFlow,
  result: StepResult,
  lookup: LookupFn,
  opts: { now?: Date } = {},
): Promise<StepResult> {
  let current = result;
  const actions = result.actions.filter((a) => a.type !== "lookup");
  const trace = [...result.trace];
  for (let i = 0; current.session.status === "awaiting_lookup"; i++) {
    if (i >= MAX_HOPS) throw new FlowError("Too many lookups in a row.");
    const ask = [...current.actions].reverse().find((a) => a.type === "lookup");
    if (!ask || ask.type !== "lookup") throw new FlowError("Call is waiting on a lookup that was never requested.");
    let fields: Record<string, string> | null = null;
    try {
      fields = ask.value ? await lookup(ask.source, ask.value) : null;
    } catch {
      fields = null; // a failed lookup takes the not_found path rather than dropping the call
    }
    current = advance(flow, current.session, { type: "lookup_result", found: !!fields, fields: fields ?? undefined }, opts);
    actions.push(...current.actions.filter((a) => a.type !== "lookup"));
    trace.push(...current.trace);
  }
  return { session: current.session, actions, trace };
}

/** Replace {{name}} with a collected variable. Unknown names render empty. */
export function interpolate(text: string, vars: Record<string, string>): string {
  return text.replace(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g, (_, name: string) => {
    const value = vars[name] ?? "";
    // Read digit strings one by one, the way a voice prompt should.
    return /^[0-9]{4,}$/.test(value) ? value.split("").join(" ") : value;
  });
}
