"use client";

import { useEffect, useState } from "react";

export const DESK_EVENT = "switchboard:desk";

export interface MyDesk {
  /** The desk this browser sits at, or null until known or when the demo is full. */
  id: string | null;
  /** Why there is no desk, when the server said so. */
  note: string | null;
}

/**
 * Which desk on the floor is mine. Run locally that is always "you"; on the
 * public demo each visitor is handed a guest desk. Asking again every minute
 * keeps the demo from giving the desk away while the wallboard is open.
 */
export function useMyDesk(): MyDesk {
  const [desk, setDesk] = useState<MyDesk>({ id: null, note: null });

  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch("/api/desk")
        .then((r) => (r.ok ? r.json() : null))
        .then((b) => alive && b && setDesk({ id: b.desk?.id ?? null, note: b.desk ? null : (b.error ?? null) }))
        .catch(() => {});
    void load();
    const t = setInterval(load, 60_000);
    // A desk action can hand out a new desk if the old lease ran out.
    const onDesk = (e: Event) => setDesk({ id: (e as CustomEvent<string>).detail, note: null });
    window.addEventListener(DESK_EVENT, onDesk);
    return () => {
      alive = false;
      clearInterval(t);
      window.removeEventListener(DESK_EVENT, onDesk);
    };
  }, []);

  return desk;
}
