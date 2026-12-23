"use client";

import { Handle, Position, type NodeProps } from "@xyflow/react";
import { portsFor } from "@switchboard/engine";
import { memo } from "react";
import { KINDS, portCaption, summary, type RFNode } from "@/lib/flow-ui";

function FlowNodeView({ data, selected }: NodeProps<RFNode>) {
  const meta = KINDS[data.flow.kind];
  const ports = portsFor(data.flow);
  const errors = data.issues.filter((i) => i.severity === "error");
  const warnings = data.issues.filter((i) => i.severity === "warning");
  const active = data.run === "active";
  const visited = data.run === "visited";

  const border = errors.length
    ? "var(--color-alert)"
    : active
      ? "var(--color-signal)"
      : selected
        ? "var(--color-ink)"
        : visited
          ? "color-mix(in oklab, var(--color-signal) 45%, var(--color-rail))"
          : "var(--color-rail-hi)";

  return (
    <div
      className="w-[232px] rounded-[10px] border bg-panel/95 transition-[border-color,box-shadow] duration-300"
      style={{
        borderColor: border,
        boxShadow: active
          ? "0 0 0 1px var(--color-signal), 0 0 28px -4px rgb(255 178 36 / 0.7)"
          : selected
            ? "0 10px 30px -12px rgb(0 0 0 / 0.9)"
            : "0 6px 20px -14px rgb(0 0 0 / 0.9)",
      }}
      data-testid={`node-${data.flow.kind}`}
    >
      {data.flow.kind !== "start" && (
        <Handle type="target" id="in" position={Position.Left} style={{ top: 22 }} />
      )}

      <div className="flex items-center gap-2 border-b border-rail px-2.5 py-2">
        <span
          className="grid size-6 place-items-center rounded-[5px] text-[13px] font-semibold text-void"
          style={{ background: meta.color }}
        >
          {meta.glyph}
        </span>
        <span className="label !text-ink/90">{meta.label}</span>
        <span
          className="led ml-auto !size-1.5"
          title={errors[0]?.message ?? warnings[0]?.message ?? "Ready"}
          style={{
            color: errors.length ? "var(--color-alert)" : warnings.length ? "var(--color-signal)" : active ? "var(--color-signal)" : "var(--color-live)",
          }}
        />
      </div>

      <p className="line-clamp-3 px-2.5 py-2 text-[12.5px] leading-snug text-ink/85">{summary(data.flow)}</p>

      {errors.length > 0 && (
        <p className="mx-2.5 mb-2 rounded bg-alert/10 px-2 py-1 font-mono text-[10px] leading-snug text-alert">
          {errors[0]!.message}
        </p>
      )}

      {ports.length > 0 && (
        <div className="border-t border-rail py-1">
          {ports.map((port) => (
            <div key={port} className="relative flex h-6 items-center justify-end pr-4">
              <span className="truncate font-mono text-[10.5px] text-dim">{portCaption(data.flow, port)}</span>
              <Handle
                type="source"
                id={port}
                position={Position.Right}
                style={{ top: "50%", right: -6, borderColor: port === "fallback" || port === "overflow" || port === "closed" ? "var(--color-alert)" : meta.color }}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export const FlowNode = memo(FlowNodeView);
