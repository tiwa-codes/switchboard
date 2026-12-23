import type { FlowGraph } from "./types";

/**
 * Made up records the demo's lookup nodes read. Hosts (the web app, tests)
 * pass these, or a real data source, to resolveLookups().
 */
export const demoRecords = {
  customers: {
    "+2348031234567": { firstName: "Bisi", name: "Bisi Adeyemi", meterNumber: "45012345678", plan: "Prepaid band A" },
    "+2348051112233": { firstName: "Chidi", name: "Chidi Nwosu", meterNumber: "45098765432", plan: "Prepaid band B" },
    "+2349062223344": { firstName: "Halima", name: "Halima Bello", meterNumber: "45055500011", plan: "Postpaid business" },
  } as Record<string, Record<string, string>>,
  meters: {
    "45012345678": { units: "3.2", owner: "+2348031234567", lastToken: "2026-12-20" },
    "45098765432": { units: "41.0", owner: "+2348051112233", lastToken: "2026-12-22" },
    "45055500011": { units: "0", owner: "+2349062223344", lastToken: "2026-11-30" },
  } as Record<string, Record<string, string>>,
};

/** Look up a demo record. Shaped like LookupFn so it plugs straight into resolveLookups(). */
export async function demoLookup(source: string, value: string): Promise<Record<string, string> | null> {
  const table = (demoRecords as Record<string, Record<string, Record<string, string>>>)[source];
  return table?.[value] ?? null;
}

/**
 * A sample flow for a made up electricity company, Lumen Power. It exercises
 * every kind of node so the builder opens on something worth exploring.
 */
export const demoFlow: FlowGraph = {
  id: "lumen-power",
  name: "Lumen Power helpline",
  nodes: [
    { id: "start", data: { kind: "start" }, position: { x: 0, y: 260 } },
    {
      id: "welcome",
      data: { kind: "say", text: "Welcome to Lumen Power. Calls are recorded for quality." },
      position: { x: 240, y: 240 },
    },
    {
      id: "lookup-caller",
      data: { kind: "lookup", source: "customers", key: "caller", saveAs: "customer" },
      position: { x: 240, y: 440 },
    },
    {
      id: "greet",
      data: { kind: "say", text: "Hello {{customer_firstName}}, good to hear from you." },
      position: { x: 520, y: 520 },
    },
    {
      id: "hours",
      data: {
        kind: "hours",
        hours: { timeZone: "Africa/Lagos", days: [1, 2, 3, 4, 5, 6], open: "08:00", close: "20:00" },
      },
      position: { x: 820, y: 300 },
    },
    {
      id: "main-menu",
      data: {
        kind: "menu",
        prompt: "For token problems, press 1. To report an outage, press 2. To speak to someone, press 0.",
        options: [
          { digit: "1", label: "Token problems" },
          { digit: "2", label: "Report an outage" },
          { digit: "0", label: "Speak to someone" },
        ],
        timeoutSeconds: 8,
        maxAttempts: 3,
      },
      position: { x: 1120, y: 120 },
    },
    {
      id: "meter",
      data: {
        kind: "collect",
        prompt: "Enter your 11 digit meter number, then press hash.",
        variable: "meterNumber",
        minDigits: 11,
        maxDigits: 11,
        timeoutSeconds: 15,
      },
      position: { x: 1160, y: -120 },
    },
    {
      id: "lookup-meter",
      data: { kind: "lookup", source: "meters", key: "meterNumber", saveAs: "meter" },
      position: { x: 1480, y: -120 },
    },
    {
      id: "meter-ack",
      data: {
        kind: "say",
        text: "Thanks. Meter {{meterNumber}} has {{meter_units}} units left. Connecting you to the token desk.",
      },
      position: { x: 1800, y: -200 },
    },
    {
      id: "meter-unknown",
      data: { kind: "say", text: "I couldn't find meter {{meterNumber}}. An agent will check it with you." },
      position: { x: 1800, y: -40 },
    },
    {
      id: "q-tokens",
      data: { kind: "queue", queue: "tokens", holdMessage: "An agent will be with you shortly.", maxWaitSeconds: 90, priority: 1 },
      position: { x: 2120, y: 60 },
    },
    {
      id: "outage-info",
      data: { kind: "say", text: "We know about outages in parts of Garki and Wuse and crews are on site." },
      position: { x: 1480, y: 180 },
    },
    {
      id: "q-outages",
      data: { kind: "queue", queue: "outages", holdMessage: "Please hold to report a new outage.", maxWaitSeconds: 60, priority: 2 },
      position: { x: 1800, y: 220 },
    },
    {
      id: "q-general",
      data: { kind: "queue", queue: "general", holdMessage: "Thanks for holding.", maxWaitSeconds: 120, priority: 0 },
      position: { x: 1480, y: 400 },
    },
    {
      id: "voicemail",
      data: { kind: "voicemail", prompt: "Leave your name, number and meter number after the tone.", maxSeconds: 60 },
      position: { x: 2120, y: 480 },
    },
    {
      id: "closed",
      data: { kind: "say", text: "Our lines are open Monday to Saturday, 8am to 8pm." },
      position: { x: 1120, y: 560 },
    },
  ],
  edges: [
    { id: "e1", source: "start", port: "next", target: "welcome" },
    { id: "e2", source: "welcome", port: "next", target: "lookup-caller" },
    { id: "e2a", source: "lookup-caller", port: "found", target: "greet" },
    { id: "e2b", source: "lookup-caller", port: "not_found", target: "hours" },
    { id: "e2c", source: "greet", port: "next", target: "hours" },
    { id: "e3", source: "hours", port: "open", target: "main-menu" },
    { id: "e4", source: "hours", port: "closed", target: "closed" },
    { id: "e5", source: "closed", port: "next", target: "voicemail" },
    { id: "e6", source: "main-menu", port: "digit:1", target: "meter" },
    { id: "e7", source: "main-menu", port: "digit:2", target: "outage-info" },
    { id: "e8", source: "main-menu", port: "digit:0", target: "q-general" },
    { id: "e9", source: "main-menu", port: "fallback", target: "q-general" },
    { id: "e10", source: "meter", port: "next", target: "lookup-meter" },
    { id: "e10a", source: "lookup-meter", port: "found", target: "meter-ack" },
    { id: "e10b", source: "lookup-meter", port: "not_found", target: "meter-unknown" },
    { id: "e10c", source: "meter-unknown", port: "next", target: "q-tokens" },
    { id: "e11", source: "meter", port: "fallback", target: "q-general" },
    { id: "e12", source: "meter-ack", port: "next", target: "q-tokens" },
    { id: "e13", source: "outage-info", port: "next", target: "q-outages" },
    { id: "e14", source: "q-tokens", port: "overflow", target: "voicemail" },
    { id: "e15", source: "q-outages", port: "overflow", target: "voicemail" },
    { id: "e16", source: "q-general", port: "overflow", target: "voicemail" },
  ],
};
