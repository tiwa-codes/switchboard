"use client";

import { DESK_EVENT } from "./use-desk";

/** POST a desk action. Resolves to the error message, or null on success. */
export async function deskAction(action: string, extra: Record<string, unknown> = {}): Promise<string | null> {
  const res = await fetch("/api/desk", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, ...extra }),
  }).catch(() => null);
  const desk = res?.headers.get("X-Switchboard-Desk");
  if (desk) window.dispatchEvent(new CustomEvent(DESK_EVENT, { detail: desk }));
  if (res?.ok) return null;
  return (await res?.json().catch(() => null))?.error ?? "Could not reach the server.";
}
