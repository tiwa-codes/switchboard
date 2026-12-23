import type { FlowGraph } from "./types";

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
      id: "hours",
      data: {
        kind: "hours",
        hours: { timeZone: "Africa/Lagos", days: [1, 2, 3, 4, 5, 6], open: "08:00", close: "20:00" },
      },
      position: { x: 520, y: 240 },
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
      position: { x: 820, y: 120 },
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
      position: { x: 1160, y: -40 },
    },
    {
      id: "meter-ack",
      data: { kind: "say", text: "Thanks. I have meter {{meterNumber}}. Connecting you to the token desk." },
      position: { x: 1480, y: -40 },
    },
    {
      id: "q-tokens",
      data: { kind: "queue", queue: "tokens", holdMessage: "An agent will be with you shortly.", maxWaitSeconds: 90, priority: 1 },
      position: { x: 1800, y: 60 },
    },
    {
      id: "outage-info",
      data: { kind: "say", text: "We know about outages in parts of Garki and Wuse and crews are on site." },
      position: { x: 1160, y: 160 },
    },
    {
      id: "q-outages",
      data: { kind: "queue", queue: "outages", holdMessage: "Please hold to report a new outage.", maxWaitSeconds: 60, priority: 2 },
      position: { x: 1480, y: 200 },
    },
    {
      id: "q-general",
      data: { kind: "queue", queue: "general", holdMessage: "Thanks for holding.", maxWaitSeconds: 120, priority: 0 },
      position: { x: 1160, y: 360 },
    },
    {
      id: "voicemail",
      data: { kind: "voicemail", prompt: "Leave your name, number and meter number after the tone.", maxSeconds: 60 },
      position: { x: 1800, y: 420 },
    },
    {
      id: "closed",
      data: { kind: "say", text: "Our lines are open Monday to Saturday, 8am to 8pm." },
      position: { x: 820, y: 460 },
    },
  ],
  edges: [
    { id: "e1", source: "start", port: "next", target: "welcome" },
    { id: "e2", source: "welcome", port: "next", target: "hours" },
    { id: "e3", source: "hours", port: "open", target: "main-menu" },
    { id: "e4", source: "hours", port: "closed", target: "closed" },
    { id: "e5", source: "closed", port: "next", target: "voicemail" },
    { id: "e6", source: "main-menu", port: "digit:1", target: "meter" },
    { id: "e7", source: "main-menu", port: "digit:2", target: "outage-info" },
    { id: "e8", source: "main-menu", port: "digit:0", target: "q-general" },
    { id: "e9", source: "main-menu", port: "fallback", target: "q-general" },
    { id: "e10", source: "meter", port: "next", target: "meter-ack" },
    { id: "e11", source: "meter", port: "fallback", target: "q-general" },
    { id: "e12", source: "meter-ack", port: "next", target: "q-tokens" },
    { id: "e13", source: "outage-info", port: "next", target: "q-outages" },
    { id: "e14", source: "q-tokens", port: "overflow", target: "voicemail" },
    { id: "e15", source: "q-outages", port: "overflow", target: "voicemail" },
    { id: "e16", source: "q-general", port: "overflow", target: "voicemail" },
  ],
};
