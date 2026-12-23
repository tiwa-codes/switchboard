"use client";

import type { WallboardSnapshot } from "@switchboard/queue";
import { useEffect, useRef, useState } from "react";

export type Connection = "connecting" | "live" | "offline";

/**
 * Subscribe to the server-sent snapshot stream. EventSource reconnects on its
 * own; we only track the state so the UI can say when it is offline.
 */
export function useWallboard() {
  const [snap, setSnap] = useState<WallboardSnapshot | null>(null);
  const [conn, setConn] = useState<Connection>("connecting");
  const [skew, setSkew] = useState(0);
  const [, tick] = useState(0);
  const failures = useRef(0);

  useEffect(() => {
    const es = new EventSource("/api/stream");
    es.addEventListener("snapshot", (e) => {
      const next = JSON.parse((e as MessageEvent).data) as WallboardSnapshot;
      failures.current = 0;
      setSkew(Date.now() - new Date(next.at).getTime());
      setSnap(next);
      setConn("live");
    });
    es.onerror = () => {
      failures.current++;
      setConn(failures.current > 1 ? "offline" : "connecting");
    };
    return () => es.close();
  }, []);

  // Re-render every second so timers count up between snapshots.
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);

  /** Seconds since an ISO time, using the server's clock. */
  const since = (iso: string) => Math.max(0, Math.floor((Date.now() - skew - new Date(iso).getTime()) / 1000));

  return { snap, conn, since };
}

export function clock(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}
