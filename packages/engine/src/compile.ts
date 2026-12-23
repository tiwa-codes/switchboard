import { isValidTimeZone, parseClock } from "./schedule";
import {
  type FlowGraph,
  type FlowNode,
  type NodeData,
  portsFor,
  TERMINAL_KINDS,
  WAITING_KINDS,
} from "./types";

export type IssueCode =
  | "NO_START"
  | "MULTIPLE_START"
  | "DANGLING_EDGE"
  | "UNKNOWN_PORT"
  | "PORT_REUSED"
  | "UNCONNECTED_PORT"
  | "UNREACHABLE"
  | "DUPLICATE_DIGIT"
  | "INVALID_DIGIT"
  | "MISSING_FIELD"
  | "INVALID_RANGE"
  | "BAD_HOURS"
  | "SILENT_LOOP";

export interface Issue {
  code: IssueCode;
  severity: "error" | "warning";
  message: string;
  nodeId?: string;
  edgeId?: string;
}

/** A node after compilation: its data plus every port resolved to a node id. */
export interface CompiledNode {
  id: string;
  data: NodeData;
  next: Record<string, string>;
}

export interface CompiledFlow {
  id: string;
  name: string;
  startId: string;
  nodes: Record<string, CompiledNode>;
}

export type CompileResult =
  | { ok: true; flow: CompiledFlow; issues: Issue[] }
  | { ok: false; issues: Issue[] };

const DIGIT = /^[0-9*#]$/;

/**
 * Check a graph and turn it into a state machine the interpreter can run.
 *
 * Errors make the result unusable. Warnings (unreachable nodes) are reported
 * but compile anyway, because a half finished canvas should still be testable.
 */
export function compile(graph: FlowGraph): CompileResult {
  const issues: Issue[] = [];
  const error = (code: IssueCode, message: string, at: { nodeId?: string; edgeId?: string } = {}) =>
    issues.push({ code, severity: "error", message, ...at });

  const byId = new Map<string, FlowNode>();
  for (const node of graph.nodes) byId.set(node.id, node);

  // 1. Exactly one entry point.
  const starts = graph.nodes.filter((n) => n.data.kind === "start");
  if (starts.length === 0) error("NO_START", "Add a Start node so calls have somewhere to begin.");
  for (const extra of starts.slice(1)) {
    error("MULTIPLE_START", "Only one Start node is allowed.", { nodeId: extra.id });
  }

  // 2. Field level checks.
  for (const node of graph.nodes) checkFields(node, error);

  // 3. Resolve edges onto ports.
  const next = new Map<string, Record<string, string>>();
  for (const node of graph.nodes) next.set(node.id, {});
  for (const edge of graph.edges) {
    const source = byId.get(edge.source);
    if (!source || !byId.has(edge.target)) {
      error("DANGLING_EDGE", "This connection points at a node that no longer exists.", { edgeId: edge.id });
      continue;
    }
    if (!portsFor(source.data).includes(edge.port)) {
      error("UNKNOWN_PORT", `"${edge.port}" is not an output of this node.`, {
        nodeId: source.id,
        edgeId: edge.id,
      });
      continue;
    }
    const ports = next.get(source.id)!;
    if (ports[edge.port] !== undefined) {
      error("PORT_REUSED", `The "${portLabel(edge.port)}" output is connected twice.`, {
        nodeId: source.id,
        edgeId: edge.id,
      });
      continue;
    }
    ports[edge.port] = edge.target;
  }

  // 4. Every output must lead somewhere, otherwise a caller falls off the flow.
  for (const node of graph.nodes) {
    const ports = next.get(node.id)!;
    for (const port of portsFor(node.data)) {
      if (ports[port] === undefined) {
        error("UNCONNECTED_PORT", `Connect the "${portLabel(port)}" output.`, { nodeId: node.id });
      }
    }
  }

  // 5. Reachability from Start (warning only).
  const start = starts[0];
  if (start) {
    const seen = new Set<string>([start.id]);
    const stack = [start.id];
    while (stack.length) {
      const id = stack.pop()!;
      for (const target of Object.values(next.get(id) ?? {})) {
        if (!seen.has(target)) {
          seen.add(target);
          stack.push(target);
        }
      }
    }
    for (const node of graph.nodes) {
      if (!seen.has(node.id)) {
        issues.push({
          code: "UNREACHABLE",
          severity: "warning",
          message: "No caller can reach this node.",
          nodeId: node.id,
        });
      }
    }
  }

  // 6. Silent loops: a cycle made only of nodes that never wait for the caller
  // would spin forever on a live line. Find strongly connected components in
  // the sub graph of instant nodes.
  for (const cycle of silentCycles(graph, next)) {
    for (const nodeId of cycle) {
      error(
        "SILENT_LOOP",
        "This node is part of a loop that never waits for the caller. Route it through a menu, a collect step or a queue.",
        { nodeId },
      );
    }
  }

  const errors = issues.filter((i) => i.severity === "error");
  if (errors.length > 0 || !start) return { ok: false, issues };

  const nodes: Record<string, CompiledNode> = {};
  for (const node of graph.nodes) {
    nodes[node.id] = { id: node.id, data: node.data, next: next.get(node.id)! };
  }
  return { ok: true, issues, flow: { id: graph.id, name: graph.name, startId: start.id, nodes } };
}

export function portLabel(port: string): string {
  if (port.startsWith("digit:")) return `key ${port.slice(6)}`;
  return port;
}

function checkFields(
  node: FlowNode,
  error: (code: IssueCode, message: string, at?: { nodeId?: string }) => void,
) {
  const at = { nodeId: node.id };
  const d = node.data;
  const blank = (s: string) => s.trim().length === 0;
  switch (d.kind) {
    case "say":
      if (blank(d.text)) error("MISSING_FIELD", "Say nodes need something to say.", at);
      break;
    case "menu": {
      if (blank(d.prompt)) error("MISSING_FIELD", "Menus need a prompt.", at);
      if (d.options.length === 0) error("MISSING_FIELD", "Menus need at least one option.", at);
      const seen = new Set<string>();
      for (const o of d.options) {
        if (!DIGIT.test(o.digit)) error("INVALID_DIGIT", `"${o.digit}" is not a phone key.`, at);
        if (seen.has(o.digit)) error("DUPLICATE_DIGIT", `Key ${o.digit} is used twice.`, at);
        seen.add(o.digit);
      }
      if (d.maxAttempts < 1) error("INVALID_RANGE", "Allow at least one attempt.", at);
      if (d.timeoutSeconds < 1) error("INVALID_RANGE", "Timeout must be at least one second.", at);
      break;
    }
    case "collect":
      if (blank(d.prompt)) error("MISSING_FIELD", "Collect steps need a prompt.", at);
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(d.variable)) {
        error("MISSING_FIELD", "Give the collected digits a variable name, like meterNumber.", at);
      }
      if (d.minDigits < 1 || d.maxDigits < d.minDigits || d.maxDigits > 32) {
        error("INVALID_RANGE", "Digit limits must satisfy 1 <= min <= max <= 32.", at);
      }
      break;
    case "hours": {
      const open = parseClock(d.hours.open);
      const close = parseClock(d.hours.close);
      if (!isValidTimeZone(d.hours.timeZone)) error("BAD_HOURS", `Unknown time zone "${d.hours.timeZone}".`, at);
      if (open === null || close === null) error("BAD_HOURS", "Hours must look like 08:00.", at);
      else if (close <= open) error("BAD_HOURS", "Closing time must be after opening time.", at);
      if (d.hours.days.length === 0) error("BAD_HOURS", "Pick at least one open day.", at);
      break;
    }
    case "lookup":
      if (blank(d.source)) error("MISSING_FIELD", "Choose a data source to look up.", at);
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(d.key)) error("MISSING_FIELD", "Look up a variable, like caller or meterNumber.", at);
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(d.saveAs)) error("MISSING_FIELD", "Name the result, like customer.", at);
      break;
    case "queue":
      if (blank(d.queue)) error("MISSING_FIELD", "Choose which queue the caller joins.", at);
      if (d.maxWaitSeconds < 5) error("INVALID_RANGE", "Max wait must be at least 5 seconds.", at);
      break;
    case "transfer":
      if (!/^\+?[0-9]{5,15}$/.test(d.to.replace(/\s/g, ""))) {
        error("MISSING_FIELD", "Transfer needs a phone number in international format.", at);
      }
      break;
    case "voicemail":
      if (d.maxSeconds < 5 || d.maxSeconds > 300) error("INVALID_RANGE", "Voicemail length must be 5 to 300 seconds.", at);
      break;
    case "start":
    case "hangup":
      break;
  }
}

/** Tarjan's algorithm over instant nodes only. Returns each looping component. */
function silentCycles(graph: FlowGraph, next: Map<string, Record<string, string>>): string[][] {
  const instant = new Set(
    graph.nodes
      .filter((n) => !WAITING_KINDS.has(n.data.kind) && !TERMINAL_KINDS.has(n.data.kind))
      .map((n) => n.id),
  );
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const result: string[][] = [];
  let counter = 0;

  const successors = (id: string) => Object.values(next.get(id) ?? {}).filter((t) => instant.has(t));

  const visit = (id: string) => {
    index.set(id, counter);
    low.set(id, counter);
    counter++;
    stack.push(id);
    onStack.add(id);
    for (const t of successors(id)) {
      if (!index.has(t)) {
        visit(t);
        low.set(id, Math.min(low.get(id)!, low.get(t)!));
      } else if (onStack.has(t)) {
        low.set(id, Math.min(low.get(id)!, index.get(t)!));
      }
    }
    if (low.get(id) === index.get(id)) {
      const component: string[] = [];
      let member: string;
      do {
        member = stack.pop()!;
        onStack.delete(member);
        component.push(member);
      } while (member !== id);
      const selfLoop = component.length === 1 && successors(id).includes(id);
      if (component.length > 1 || selfLoop) result.push(component);
    }
  };

  for (const id of instant) if (!index.has(id)) visit(id);
  return result;
}
