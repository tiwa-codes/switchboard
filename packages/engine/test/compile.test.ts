import { describe, expect, it } from "vitest";
import { compile, demoFlow, type FlowGraph } from "../src";

const clone = (g: FlowGraph): FlowGraph => structuredClone(g);
const codes = (g: FlowGraph) => {
  const r = compile(g);
  return r.issues.map((i) => `${i.code}${i.nodeId ? `@${i.nodeId}` : ""}`);
};

describe("compile", () => {
  it("compiles the demo flow with no issues", () => {
    const result = compile(demoFlow);
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
    if (result.ok) {
      expect(result.flow.startId).toBe("start");
      expect(result.flow.nodes["main-menu"]!.next).toEqual({
        "digit:1": "meter",
        "digit:2": "outage-info",
        "digit:0": "q-general",
        fallback: "q-general",
      });
    }
  });

  it("requires exactly one start node", () => {
    const none = clone(demoFlow);
    none.nodes = none.nodes.filter((n) => n.id !== "start");
    none.edges = none.edges.filter((e) => e.source !== "start");
    expect(codes(none)).toContain("NO_START");

    const two = clone(demoFlow);
    two.nodes.push({ id: "start-2", data: { kind: "start" } });
    two.edges.push({ id: "x", source: "start-2", port: "next", target: "welcome" });
    expect(codes(two)).toContain("MULTIPLE_START@start-2");
  });

  it("flags outputs that lead nowhere", () => {
    const g = clone(demoFlow);
    g.edges = g.edges.filter((e) => e.id !== "e9"); // main-menu fallback
    const result = compile(g);
    expect(result.ok).toBe(false);
    expect(result.issues).toContainEqual(
      expect.objectContaining({ code: "UNCONNECTED_PORT", nodeId: "main-menu", message: 'Connect the "fallback" output.' }),
    );
  });

  it("rejects edges from ports a node does not have", () => {
    const g = clone(demoFlow);
    g.edges.push({ id: "bad", source: "main-menu", port: "digit:9", target: "voicemail" });
    expect(codes(g)).toContain("UNKNOWN_PORT@main-menu");
  });

  it("rejects one port wired twice and edges to deleted nodes", () => {
    const g = clone(demoFlow);
    g.edges.push({ id: "dup", source: "welcome", port: "next", target: "voicemail" });
    g.edges.push({ id: "ghost", source: "welcome", port: "next", target: "deleted" });
    expect(codes(g)).toEqual(expect.arrayContaining(["PORT_REUSED@welcome", "DANGLING_EDGE"]));
  });

  it("warns about unreachable nodes but still compiles", () => {
    const g = clone(demoFlow);
    g.nodes.push({ id: "orphan", data: { kind: "hangup", message: "bye" } });
    const result = compile(g);
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([expect.objectContaining({ code: "UNREACHABLE", severity: "warning", nodeId: "orphan" })]);
  });

  it("catches duplicate and invalid menu keys", () => {
    const g = clone(demoFlow);
    const menu = g.nodes.find((n) => n.id === "main-menu")!;
    if (menu.data.kind !== "menu") throw new Error("fixture");
    menu.data.options.push({ digit: "1", label: "again" }, { digit: "12", label: "too long" });
    expect(codes(g)).toEqual(expect.arrayContaining(["DUPLICATE_DIGIT@main-menu", "INVALID_DIGIT@main-menu"]));
  });

  it("checks lookup settings", () => {
    const g = clone(demoFlow);
    const node = g.nodes.find((n) => n.id === "lookup-meter")!;
    node.data = { kind: "lookup", source: "", key: "meter number", saveAs: "1x" };
    expect(compile(g).issues.filter((i) => i.nodeId === "lookup-meter").map((i) => i.code)).toEqual([
      "MISSING_FIELD",
      "MISSING_FIELD",
      "MISSING_FIELD",
    ]);
  });

  it("checks opening hours", () => {
    const g = clone(demoFlow);
    const hours = g.nodes.find((n) => n.id === "hours")!;
    if (hours.data.kind !== "hours") throw new Error("fixture");
    hours.data.hours = { timeZone: "Mars/Olympus", days: [], open: "18:00", close: "09:00" };
    const issues = compile(g).issues.filter((i) => i.code === "BAD_HOURS").map((i) => i.message);
    expect(issues).toEqual([
      'Unknown time zone "Mars/Olympus".',
      "Closing time must be after opening time.",
      "Pick at least one open day.",
    ]);
  });

  it("rejects loops that never wait for the caller", () => {
    const g: FlowGraph = {
      id: "loop",
      name: "loop",
      nodes: [
        { id: "s", data: { kind: "start" } },
        { id: "a", data: { kind: "say", text: "a" } },
        { id: "b", data: { kind: "say", text: "b" } },
      ],
      edges: [
        { id: "1", source: "s", port: "next", target: "a" },
        { id: "2", source: "a", port: "next", target: "b" },
        { id: "3", source: "b", port: "next", target: "a" },
      ],
    };
    expect(codes(g).sort()).toEqual(["SILENT_LOOP@a", "SILENT_LOOP@b"]);
  });

  it("allows loops that pass through a menu", () => {
    const g: FlowGraph = {
      id: "menu-loop",
      name: "menu loop",
      nodes: [
        { id: "s", data: { kind: "start" } },
        {
          id: "m",
          data: { kind: "menu", prompt: "Press 9 to hear this again", options: [{ digit: "9", label: "repeat" }], timeoutSeconds: 5, maxAttempts: 2 },
        },
        { id: "say", data: { kind: "say", text: "Here it is again." } },
        { id: "bye", data: { kind: "hangup", message: "" } },
      ],
      edges: [
        { id: "1", source: "s", port: "next", target: "m" },
        { id: "2", source: "m", port: "digit:9", target: "say" },
        { id: "3", source: "say", port: "next", target: "m" },
        { id: "4", source: "m", port: "fallback", target: "bye" },
      ],
    };
    expect(compile(g)).toMatchObject({ ok: true, issues: [] });
  });
});
