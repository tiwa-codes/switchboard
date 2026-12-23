import type { Edge, Node } from "@xyflow/react";
import { portLabel, portsFor, type FlowGraph, type Issue, type NodeData, type NodeKind } from "@switchboard/engine";

export interface KindMeta {
  label: string;
  hint: string;
  color: string;
  glyph: string;
  make: () => NodeData;
}

export const KINDS: Record<NodeKind, KindMeta> = {
  start: { label: "Incoming call", hint: "Where every call begins", color: "#3ef0a6", glyph: "◉", make: () => ({ kind: "start" }) },
  say: { label: "Say", hint: "Read a message to the caller", color: "#c9d3e3", glyph: "❝", make: () => ({ kind: "say", text: "Thanks for calling." }) },
  menu: {
    label: "Menu",
    hint: "Press 1 for this, 2 for that",
    color: "#ffb224",
    glyph: "#",
    make: () => ({
      kind: "menu",
      prompt: "For sales press 1. For support press 2.",
      options: [
        { digit: "1", label: "Sales" },
        { digit: "2", label: "Support" },
      ],
      timeoutSeconds: 8,
      maxAttempts: 3,
    }),
  },
  collect: {
    label: "Collect digits",
    hint: "Account, meter or order number",
    color: "#49d3ff",
    glyph: "⌨",
    make: () => ({
      kind: "collect",
      prompt: "Enter your account number, then press hash.",
      variable: "accountNumber",
      minDigits: 6,
      maxDigits: 10,
      timeoutSeconds: 15,
    }),
  },
  hours: {
    label: "Opening hours",
    hint: "Branch on the time of day",
    color: "#a98bff",
    glyph: "◷",
    make: () => ({
      kind: "hours",
      hours: { timeZone: "Africa/Lagos", days: [1, 2, 3, 4, 5], open: "08:00", close: "18:00" },
    }),
  },
  lookup: {
    label: "Look up",
    hint: "Fetch a record and branch on it",
    color: "#3ef0a6",
    glyph: "⌕",
    make: () => ({ kind: "lookup", source: "customers", key: "caller", saveAs: "customer" }),
  },
  queue: {
    label: "Queue",
    hint: "Hold for the next free agent",
    color: "#ff8a3d",
    glyph: "≡",
    make: () => ({ kind: "queue", queue: "general", holdMessage: "Please hold.", maxWaitSeconds: 90, priority: 0 }),
  },
  voicemail: {
    label: "Voicemail",
    hint: "Record a message",
    color: "#ff4d7d",
    glyph: "●",
    make: () => ({ kind: "voicemail", prompt: "Leave a message after the tone.", maxSeconds: 60 }),
  },
  transfer: {
    label: "Transfer",
    hint: "Send the call to another number",
    color: "#49d3ff",
    glyph: "↗",
    make: () => ({ kind: "transfer", to: "+2348000000000", announce: "Transferring you now." }),
  },
  hangup: { label: "Hang up", hint: "Say goodbye and end the call", color: "#8592a8", glyph: "⏻", make: () => ({ kind: "hangup", message: "Goodbye." }) },
};

export const PALETTE: NodeKind[] = ["say", "menu", "collect", "lookup", "hours", "queue", "voicemail", "transfer", "hangup"];

export type RunState = "idle" | "active" | "visited";

export interface FlowNodeData extends Record<string, unknown> {
  flow: NodeData;
  issues: Issue[];
  run: RunState;
}

export type RFNode = Node<FlowNodeData, "flow">;

export function toRF(graph: FlowGraph): { nodes: RFNode[]; edges: Edge[] } {
  return {
    nodes: graph.nodes.map((n) => ({
      id: n.id,
      type: "flow",
      position: n.position ?? { x: 0, y: 0 },
      data: { flow: n.data, issues: [], run: "idle" },
      deletable: n.data.kind !== "start",
    })),
    edges: graph.edges.map((e) => makeEdge(e.source, e.port, e.target, e.id)),
  };
}

export function fromRF(id: string, name: string, nodes: RFNode[], edges: Edge[]): FlowGraph {
  return {
    id,
    name,
    nodes: nodes.map((n) => ({
      id: n.id,
      data: n.data.flow,
      position: { x: Math.round(n.position.x), y: Math.round(n.position.y) },
    })),
    edges: edges.map((e) => ({ id: e.id, source: e.source, port: e.sourceHandle ?? "next", target: e.target })),
  };
}

export function makeEdge(source: string, port: string, target: string, id?: string): Edge {
  return {
    id: id ?? `e-${source}-${port}-${target}`.replace(/[^a-zA-Z0-9-_:]/g, ""),
    source,
    sourceHandle: port,
    target,
    targetHandle: "in",
    type: "smoothstep",
    label: port === "next" ? undefined : portLabel(port),
  };
}

/** Drop edges whose port disappeared, for example after deleting a menu option. */
export function pruneEdges(nodes: RFNode[], edges: Edge[]): Edge[] {
  const ports = new Map(nodes.map((n) => [n.id, new Set(portsFor(n.data.flow))]));
  return edges.filter((e) => ports.get(e.source)?.has(e.sourceHandle ?? "next") && ports.has(e.target));
}

export function newNodeId(kind: NodeKind): string {
  return `${kind}-${Math.random().toString(36).slice(2, 7)}`;
}

const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function describeDays(days: number[]): string {
  const sorted = [...days].sort((a, b) => a - b);
  if (sorted.length === 0) return "never";
  const contiguous = sorted.every((d, i) => i === 0 || d === sorted[i - 1]! + 1);
  if (contiguous && sorted.length > 2) return `${DAY[sorted[0]!]}–${DAY[sorted.at(-1)!]}`;
  return sorted.map((d) => DAY[d]).join(" ");
}

export function summary(d: NodeData): string {
  switch (d.kind) {
    case "start":
      return "A caller dials in";
    case "say":
      return d.text;
    case "menu":
      return d.prompt;
    case "collect":
      return `Saves ${d.minDigits === d.maxDigits ? d.minDigits : `${d.minDigits}–${d.maxDigits}`} digits as {{${d.variable}}}`;
    case "hours":
      return `${describeDays(d.hours.days)} ${d.hours.open}–${d.hours.close} · ${d.hours.timeZone.split("/").pop()?.replace("_", " ")}`;
    case "lookup":
      return `${d.key} in ${d.source} → {{${d.saveAs}_…}}`;
    case "queue":
      return `${d.queue} · waits up to ${d.maxWaitSeconds}s${d.priority ? ` · priority ${d.priority}` : ""}`;
    case "voicemail":
      return d.prompt;
    case "transfer":
      return `${d.to}`;
    case "hangup":
      return d.message || "Ends the call";
  }
}

export function portCaption(d: NodeData, port: string): string {
  if (d.kind === "menu" && port.startsWith("digit:")) {
    const digit = port.slice(6);
    return `${digit}  ${d.options.find((o) => o.digit === digit)?.label ?? ""}`;
  }
  if (port === "fallback") return d.kind === "menu" ? "no valid key" : "gave up";
  if (port === "not_found") return "not found";
  return port;
}
