import type { AgentView, CallView, QueueStats } from "@switchboard/queue";
import { describe, expect, it } from "vitest";
import { floorStatus, history, phone, rankWaiting } from "../components/wallboard/floor-status";

const NOW = Date.parse("2026-01-01T12:00:00Z");
const since = (iso: string) => Math.floor((NOW - Date.parse(iso)) / 1000);
const ago = (s: number) => new Date(NOW - s * 1000).toISOString();

const queue = (id: string, label: string, slaSeconds: number) => ({ id, label, slaSeconds }) as QueueStats;
const queues = [queue("tokens", "Tokens", 20), queue("outages", "Outages", 15)];
const call = (id: string, q: string, waited: number, extra: Partial<CallView> = {}) =>
  ({ id, queue: q, caller: "+2348030000001", status: "waiting", priority: 0, enqueuedAt: ago(waited), ...extra }) as CallView;
const agent = (id: string, status: AgentView["status"], queues = ["tokens", "outages"]) => ({ id, name: id, status, queues }) as AgentView;

describe("floor status", () => {
  it("ranks callers by how far past their own target they are, not by raw wait", () => {
    const waiting = [call("a", "tokens", 30), call("b", "outages", 28), call("c", "tokens", 5)];
    expect(rankWaiting({ waiting, queues }, since).map((r) => [r.call.id, r.over])).toEqual([
      ["b", 13],
      ["a", 10],
      ["c", -15],
    ]);
  });

  it("names the queue and caller that need help", () => {
    const s = floorStatus(
      { waiting: [call("a", "outages", 102)], queues, agents: [agent("ada", "on_call"), agent("kemi", "wrap_up"), agent("you", "offline")] },
      since,
      "you",
    );
    expect(s.headline).toBe("Outages needs someone now");
    expect(s.detail).toBe("0803 000 0001 has waited 1:42 against a 15 second target. Both agents on Outages are busy.");
  });

  it("does not count a free agent who cannot take the queue in trouble", () => {
    const agents = [agent("ada", "on_call"), agent("kemi", "on_call"), agent("ibrahim", "available", ["general"])];
    expect(floorStatus({ waiting: [call("a", "tokens", 40)], queues, agents }, since, null).detail).toMatch(/Both agents on Tokens are busy\.$/);
  });

  it("ignores callers already ringing at a desk", () => {
    const waiting = [call("a", "outages", 102, { status: "offered" })];
    expect(floorStatus({ waiting, queues, agents: [] }, since, null).headline).toBe("Nobody is waiting");
  });

  it("says so when everyone waiting is inside target", () => {
    const s = floorStatus({ waiting: [call("a", "tokens", 4)], queues, agents: [agent("ada", "available"), agent("kemi", "on_call")] }, since, null);
    expect(s).toEqual({ headline: "Every caller is inside target", detail: "One caller is waiting. One of two agents is free." });
  });

  it("formats numbers and call history", () => {
    expect(phone("+2348031234567")).toBe("0803 123 4567");
    expect(phone("+15550100")).toBe("+15550100");
    expect([undefined, 1, 2, 3].map(history)).toEqual([
      "First call this week",
      "Called once already this week",
      "Called twice already this week",
      "Called three times already this week",
    ]);
  });
});
