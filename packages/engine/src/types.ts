/**
 * The IVR graph as the builder edits it. This shape maps one to one onto the
 * canvas: every node is a box, every edge leaves a named handle ("port") on
 * its source node. The compiler turns this loose graph into a checked
 * state machine (see compile.ts).
 */

export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6; // 0 = Sunday

export interface OpeningHours {
  /** IANA time zone, for example "Africa/Lagos". */
  timeZone: string;
  /** Days the line is open. */
  days: Weekday[];
  /** "HH:MM" in 24 hour time, local to timeZone. */
  open: string;
  /** "HH:MM", exclusive. Must be later than open. */
  close: string;
}

export interface MenuOption {
  /** One DTMF key: 0-9, * or #. */
  digit: string;
  label: string;
}

export type NodeData =
  | { kind: "start" }
  | { kind: "say"; text: string }
  | {
      kind: "menu";
      prompt: string;
      options: MenuOption[];
      /** Seconds to wait for a key before counting a timeout. */
      timeoutSeconds: number;
      /** How many invalid or silent attempts before the fallback port. */
      maxAttempts: number;
    }
  | {
      kind: "collect";
      prompt: string;
      /** Variable the digits are stored under, for example "meterNumber". */
      variable: string;
      minDigits: number;
      maxDigits: number;
      timeoutSeconds: number;
    }
  | { kind: "hours"; hours: OpeningHours }
  | {
      kind: "lookup";
      /** Named data source the host knows how to query, for example "customers". */
      source: string;
      /** Variable whose value is looked up, for example "caller" or "meterNumber". */
      key: string;
      /** Prefix for the fields that come back: "customer" gives {{customer_name}}. */
      saveAs: string;
    }
  | {
      kind: "queue";
      queue: string;
      holdMessage: string;
      /** After this many seconds waiting, the call leaves by the overflow port. */
      maxWaitSeconds: number;
      priority: number;
    }
  | { kind: "voicemail"; prompt: string; maxSeconds: number }
  | { kind: "transfer"; to: string; announce: string }
  | { kind: "hangup"; message: string };

export type NodeKind = NodeData["kind"];

export interface FlowNode {
  id: string;
  data: NodeData;
  /** Canvas position. The engine ignores it. */
  position?: { x: number; y: number };
}

export interface FlowEdge {
  id: string;
  source: string;
  /** Port on the source node, see portsFor(). */
  port: string;
  target: string;
}

export interface FlowGraph {
  id: string;
  name: string;
  nodes: FlowNode[];
  edges: FlowEdge[];
}

/** Output ports each node kind exposes. Menu ports depend on its options. */
export function portsFor(data: NodeData): string[] {
  switch (data.kind) {
    case "start":
    case "say":
      return ["next"];
    case "collect":
      return ["next", "fallback"];
    case "menu":
      return [...data.options.map((o) => `digit:${o.digit}`), "fallback"];
    case "hours":
      return ["open", "closed"];
    case "lookup":
      return ["found", "not_found"];
    case "queue":
      return ["overflow"];
    case "voicemail":
    case "transfer":
    case "hangup":
      return [];
  }
}

/** Node kinds that pause the call to wait for something outside the flow. */
export const WAITING_KINDS: ReadonlySet<NodeKind> = new Set(["menu", "collect", "queue"]);

/** Node kinds that end the flow. */
export const TERMINAL_KINDS: ReadonlySet<NodeKind> = new Set(["voicemail", "transfer", "hangup"]);
