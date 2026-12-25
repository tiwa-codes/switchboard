import type { AgentStatus } from "@switchboard/queue";

export const STATUS: Record<AgentStatus, { label: string }> = {
  available: { label: "Available" },
  ringing: { label: "Ringing" },
  on_call: { label: "On call" },
  wrap_up: { label: "Wrap up" },
  offline: { label: "Offline" },
};
