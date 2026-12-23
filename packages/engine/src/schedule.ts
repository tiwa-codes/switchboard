import type { OpeningHours, Weekday } from "./types";

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function parseClock(value: string): number | null {
  const m = TIME.exec(value);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

const WEEKDAYS: Record<string, Weekday> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Weekday and minute of the day for an instant, as seen in a time zone. */
export function localClock(at: Date, timeZone: string): { day: Weekday; minute: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const day = WEEKDAYS[get("weekday")];
  if (day === undefined) throw new Error(`Could not read weekday for ${timeZone}`);
  return { day, minute: Number(get("hour")) * 60 + Number(get("minute")) };
}

export function isOpen(hours: OpeningHours, at: Date): boolean {
  const open = parseClock(hours.open);
  const close = parseClock(hours.close);
  if (open === null || close === null) return false;
  const { day, minute } = localClock(at, hours.timeZone);
  return hours.days.includes(day) && minute >= open && minute < close;
}
