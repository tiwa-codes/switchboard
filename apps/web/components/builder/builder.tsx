"use client";

import {
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  type Edge,
  type EdgeChange,
  type NodeChange,
} from "@xyflow/react";
import { compile, demoFlow, type FlowGraph, type NodeData, type NodeKind, type TraceStep } from "@switchboard/engine";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fromRF, KINDS, makeEdge, newNodeId, PALETTE, pruneEdges, toRF, type RFNode, type RunState } from "@/lib/flow-ui";
import { FlowNode } from "./flow-node";
import { Inspector } from "./inspector";
import { Phone } from "./phone";
import { useSimulator } from "./use-simulator";

const STORAGE_KEY = "switchboard:draft:v1";
const nodeTypes = { flow: FlowNode };

/** `demo` hides publishing: the public demo has no phone line, and edits stay in the visitor's browser. */
export function Builder({ demo = false }: { demo?: boolean }) {
  return (
    <ReactFlowProvider>
      <BuilderInner demo={demo} />
    </ReactFlowProvider>
  );
}

function BuilderInner({ demo }: { demo: boolean }) {
  const initial = useMemo(() => toRF(demoFlow), []);
  const [nodes, setNodes] = useState<RFNode[]>(initial.nodes);
  const [edges, setEdges] = useState<Edge[]>(initial.edges);
  const [meta, setMeta] = useState({ id: demoFlow.id, name: demoFlow.name });
  const [run, setRun] = useState<{ nodes: Map<string, RunState>; edges: Set<string> }>({ nodes: new Map(), edges: new Set() });
  const [toast, setToast] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const loaded = useRef(false);
  const rf = useReactFlow();

  // Restore the last draft from this browser.
  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const graph = JSON.parse(raw) as FlowGraph;
        const next = toRF(graph);
        setNodes(next.nodes);
        setEdges(next.edges);
        setMeta({ id: graph.id, name: graph.name });
      }
    } catch {
      localStorage.removeItem(STORAGE_KEY);
    }
    loaded.current = true;
  }, []);

  const graph = useMemo(() => fromRF(meta.id, meta.name, nodes, edges), [meta, nodes, edges]);
  const result = useMemo(() => compile(graph), [graph]);
  const errors = result.issues.filter((i) => i.severity === "error");

  useEffect(() => {
    if (!loaded.current) return;
    const t = setTimeout(() => localStorage.setItem(STORAGE_KEY, JSON.stringify(graph)), 300);
    return () => clearTimeout(t);
  }, [graph]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  // ------------------------------------------------------------- simulation
  const onHop = useCallback((hop: TraceStep) => {
    setRun((prev) => {
      const nodesState = new Map(prev.nodes);
      for (const [id, s] of nodesState) if (s === "active") nodesState.set(id, "visited");
      nodesState.set(hop.nodeId, "active");
      const edgesState = new Set(prev.edges);
      if (hop.via) edgesState.add(`${hop.nodeId}|${hop.via}`);
      return { nodes: nodesState, edges: edgesState };
    });
  }, []);
  const onReset = useCallback(() => setRun({ nodes: new Map(), edges: new Set() }), []);
  const sim = useSimulator({ flow: result.ok ? result.flow : null, onHop, onReset });

  // ------------------------------------------------------------- rendering
  const issuesByNode = useMemo(() => {
    const map = new Map<string, typeof result.issues>();
    for (const i of result.issues) if (i.nodeId) map.set(i.nodeId, [...(map.get(i.nodeId) ?? []), i]);
    return map;
  }, [result]);

  const viewNodes = useMemo(
    () =>
      nodes.map((n) => ({
        ...n,
        data: { ...n.data, issues: issuesByNode.get(n.id) ?? [], run: run.nodes.get(n.id) ?? "idle" },
      })),
    [nodes, issuesByNode, run],
  );
  const viewEdges = useMemo(
    () => edges.map((e) => ({ ...e, className: run.edges.has(`${e.source}|${e.sourceHandle}`) ? "traversed" : undefined })),
    [edges, run],
  );

  const onNodesChange = useCallback((changes: NodeChange<RFNode>[]) => {
    setNodes((ns) => {
      const next = applyNodeChanges(changes, ns);
      if (changes.some((c) => c.type === "remove")) setEdges((es) => pruneEdges(next, es));
      return next;
    });
  }, []);
  const onEdgesChange = useCallback((changes: EdgeChange[]) => setEdges((es) => applyEdgeChanges(changes, es)), []);

  const onConnect = useCallback((c: Connection) => {
    const port = c.sourceHandle;
    if (!port || c.source === c.target) return;
    setEdges((es) =>
      addEdge(
        makeEdge(c.source, port, c.target),
        // One output, one wire: reconnecting a port replaces its old edge.
        es.filter((e) => !(e.source === c.source && e.sourceHandle === port)),
      ),
    );
  }, []);

  const addNode = useCallback(
    (kind: NodeKind, position?: { x: number; y: number }) => {
      const id = newNodeId(kind);
      const pos =
        position ??
        rf.screenToFlowPosition({ x: window.innerWidth / 2 - 120, y: window.innerHeight / 2 - 60 });
      setNodes((ns) => [
        ...ns.map((n) => ({ ...n, selected: false })),
        { id, type: "flow", position: pos, data: { flow: KINDS[kind].make(), issues: [], run: "idle" }, selected: true },
      ]);
    },
    [rf],
  );

  const selected = nodes.find((n) => n.selected);

  const updateNode = (id: string, data: NodeData) => {
    setNodes((ns) => {
      const next = ns.map((n) => (n.id === id ? { ...n, data: { ...n.data, flow: data } } : n));
      setEdges((es) => pruneEdges(next, es));
      return next;
    });
  };

  const deleteNode = (id: string) => {
    setNodes((ns) => {
      const next = ns.filter((n) => n.id !== id);
      setEdges((es) => pruneEdges(next, es));
      return next;
    });
  };

  const resetDemo = () => {
    sim.reset();
    const next = toRF(demoFlow);
    setNodes(next.nodes);
    setEdges(next.edges);
    setMeta({ id: demoFlow.id, name: demoFlow.name });
    setTimeout(() => rf.fitView({ duration: 400 }), 50);
  };

  const exportJson = () => {
    const blob = new Blob([JSON.stringify(graph, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${graph.id}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const publish = async () => {
    const res = await fetch("/api/flows/published", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(graph),
    }).catch(() => null);
    const body = await res?.json().catch(() => null);
    if (res?.ok) setToast({ tone: "ok", text: "Published. Calls to the phone line now use this flow." });
    else setToast({ tone: "bad", text: body?.error ?? "Could not reach the server." });
  };

  return (
    <div className="grid h-[calc(100dvh-3.5rem)] grid-cols-[208px_1fr_340px]">
      {/* Palette */}
      <aside className="flex min-h-0 flex-col border-r border-rail bg-deck/60">
        <div className="border-b border-rail p-3">
          <p className="label">Parts</p>
          <p className="mt-1 text-[11.5px] leading-snug text-faint">Drag onto the canvas, then wire outputs to inputs.</p>
        </div>
        <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-2">
          {PALETTE.map((kind) => {
            const m = KINDS[kind];
            return (
              <button
                key={kind}
                draggable
                onDragStart={(e) => e.dataTransfer.setData("application/switchboard", kind)}
                onClick={() => addNode(kind)}
                className="group flex w-full cursor-grab items-center gap-2.5 rounded-lg border border-rail bg-panel p-2 text-left transition hover:border-rail-hi active:cursor-grabbing"
                data-testid={`palette-${kind}`}
              >
                <span className="grid size-7 shrink-0 place-items-center rounded-md text-sm font-semibold text-void" style={{ background: m.color }}>
                  {m.glyph}
                </span>
                <span className="min-w-0">
                  <span className="block text-[13px] font-medium">{m.label}</span>
                  <span className="block truncate text-[10.5px] text-faint">{m.hint}</span>
                </span>
              </button>
            );
          })}
        </div>
        <IssueList issues={result.issues} onFocus={(id) => {
          const n = nodes.find((x) => x.id === id);
          if (!n) return;
          setNodes((ns) => ns.map((x) => ({ ...x, selected: x.id === id })));
          rf.setCenter(n.position.x + 116, n.position.y + 60, { zoom: 1.1, duration: 500 });
        }} />
      </aside>

      {/* Canvas */}
      <section
        className="relative min-h-0"
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
        }}
        onDrop={(e) => {
          const kind = e.dataTransfer.getData("application/switchboard") as NodeKind;
          if (!kind || !(kind in KINDS)) return;
          e.preventDefault();
          addNode(kind, rf.screenToFlowPosition({ x: e.clientX - 116, y: e.clientY - 24 }));
        }}
      >
        <ReactFlow
          nodes={viewNodes}
          edges={viewEdges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          fitView
          fitViewOptions={{ padding: 0.15 }}
          minZoom={0.25}
          proOptions={{ hideAttribution: true }}
          deleteKeyCode={["Backspace", "Delete"]}
        >
          <Background variant={BackgroundVariant.Dots} gap={24} size={1} color="#273246" />
          <Controls position="bottom-left" showInteractive={false} />
          <MiniMap
            position="bottom-right"
            pannable
            zoomable
            nodeColor={(n) => KINDS[(n.data as RFNode["data"]).flow.kind].color}
            nodeStrokeWidth={0}
            className="!rounded-lg !border !border-rail"
          />
        </ReactFlow>

        {/* Toolbar */}
        <div className="pointer-events-none absolute inset-x-3 top-3 flex items-start gap-2">
          <div className="bezel pointer-events-auto flex items-center gap-3 px-3 py-2">
            <input
              className="w-52 bg-transparent text-[15px] font-semibold focus:outline-none"
              value={meta.name}
              aria-label="Flow name"
              onChange={(e) => setMeta((m) => ({ ...m, name: e.target.value }))}
            />
            <span
              className="flex items-center gap-1.5 rounded-full px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider"
              style={{
                color: errors.length ? "var(--color-alert)" : "var(--color-live)",
                background: errors.length ? "rgb(255 77 125 / 0.1)" : "rgb(62 240 166 / 0.1)",
              }}
              data-testid="compile-status"
            >
              <span className="led !size-1.5" />
              {errors.length ? `${errors.length} error${errors.length > 1 ? "s" : ""}` : `Compiled · ${nodes.length} nodes`}
            </span>
          </div>
          <div className="pointer-events-auto ml-auto flex gap-1.5">
            <button className="btn bg-panel" onClick={resetDemo}>Reset demo</button>
            <button className="btn bg-panel" onClick={exportJson}>Export JSON</button>
            {demo ? (
              <span className="btn cursor-default bg-panel text-dim" title="The live demo has no phone line. Your flow is saved in this browser, and the simulator runs it.">
                Saved in this browser
              </span>
            ) : (
              <button className="btn-hot" onClick={publish} disabled={errors.length > 0}>
                Publish to line
              </button>
            )}
          </div>
        </div>

        {selected && (
          <div className="bezel absolute right-3 top-16 z-10 max-h-[calc(100%-6rem)] w-[300px] overflow-y-auto">
            <Inspector
              nodeId={selected.id}
              data={selected.data.flow}
              issues={issuesByNode.get(selected.id) ?? []}
              onChange={(d) => updateNode(selected.id, d)}
              onDelete={() => deleteNode(selected.id)}
            />
          </div>
        )}

        {toast && (
          <div
            role="status"
            className={`bezel animate-rise absolute bottom-4 left-1/2 z-20 -translate-x-1/2 px-4 py-2 font-mono text-xs ${
              toast.tone === "ok" ? "text-live" : "text-alert"
            }`}
          >
            {toast.text}
          </div>
        )}
      </section>

      {/* Phone */}
      <aside className="flex min-h-0 flex-col gap-3 border-l border-rail bg-deck/60 p-3">
        <div className="min-h-0 flex-1">
          <Phone sim={sim} flow={result.ok ? result.flow : null} compileError={errors[0] ? `Fix ${errors.length} error${errors.length > 1 ? "s" : ""} to test` : null} />
        </div>
        <Link href="/wallboard" target="_blank" className="btn w-full">
          Open the live wallboard ↗
        </Link>
      </aside>
    </div>
  );
}

function IssueList({ issues, onFocus }: { issues: ReturnType<typeof compile>["issues"]; onFocus: (id: string) => void }) {
  if (issues.length === 0) {
    return (
      <div className="border-t border-rail p-3">
        <p className="label !text-live">All checks pass</p>
        <p className="mt-1 text-[11px] text-faint">Every output is wired, no silent loops, hours are valid.</p>
      </div>
    );
  }
  return (
    <div className="max-h-[40%] overflow-y-auto border-t border-rail p-2" data-testid="issues">
      <p className="label px-1 pb-1.5">Checks</p>
      <ul className="space-y-1">
        {issues.map((i, n) => (
          <li key={n}>
            <button
              onClick={() => i.nodeId && onFocus(i.nodeId)}
              className={`w-full rounded px-2 py-1.5 text-left font-mono text-[10.5px] leading-snug transition hover:brightness-125 ${
                i.severity === "error" ? "bg-alert/10 text-alert" : "bg-signal/10 text-signal"
              }`}
            >
              {i.message}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
