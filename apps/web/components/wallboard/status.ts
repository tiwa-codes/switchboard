import type { AgentStatus } from "@switchboard/queue";

export const STATUS: Record<AgentStatus, { label: string; color: string }> = {
  available: { label: "Available", color: "var(--color-live)" },
  ringing: { label: "Ringing", color: "var(--color-ring)" },
  on_call: { label: "On call", color: "var(--color-signal)" },
  wrap_up: { label: "Wrap up", color: "var(--color-wrap)" },
  offline: { label: "Offline", color: "var(--color-faint)" },
};
