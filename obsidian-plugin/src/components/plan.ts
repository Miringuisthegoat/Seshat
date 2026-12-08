import type { PlanSession, PlanTopic } from "../types/phase5";

export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export const WEEKDAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export const DEFAULT_MINUTES: Record<string, number> = { mon: 60, tue: 60, wed: 60, thu: 60, fri: 60, sat: 60, sun: 60 };
export const PRIORITY_LABELS: Record<number, string> = { 1: "Low", 2: "Normal", 3: "High" };
export const DIFFICULTY_LABELS: Record<number, string> = { 1: "Very easy", 2: "Easy", 3: "Medium", 4: "Hard", 5: "Very hard" };

export function formatMinutes(m: number): string {
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h}h ${r}m` : `${h}h`;
}

/** Whole minutes 0-600 from a text box; null when it is not a usable number. */
export function parseMinutes(text: string, max = 600): number | null {
  const t = text.trim();
  if (!/^\d{1,4}$/.test(t)) return null;
  const n = Number(t);
  return n >= 0 && n <= max ? n : null;
}

export function isIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function addDays(iso: string, n: number): string {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Monday of the local week containing `now` (local calendar, matching what the engine calls today). */
export function mondayOf(now: Date = new Date()): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const back = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - back);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

export function dayLabel(iso: string): string {
  return new Date(iso + "T12:00:00").toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "short" });
}

export function groupByDay(sessions: PlanSession[], weekStart: string): { day: string; sessions: PlanSession[]; minutes: number }[] {
  return Array.from({ length: 7 }, (_, i) => {
    const day = addDays(weekStart, i);
    const list = sessions.filter((s) => s.day === day);
    return { day, sessions: list, minutes: list.filter((s) => s.status !== "skipped").reduce((a, s) => a + s.minutes, 0) };
  });
}

export function sessionTitle(s: PlanSession): string {
  return s.kind === "review" ? "Flashcard review" : s.topic_title ?? "(deleted topic)";
}

export function topicMeta(t: PlanTopic): string {
  const bits = [`${PRIORITY_LABELS[t.priority] ?? t.priority} priority`, DIFFICULTY_LABELS[t.difficulty] ?? `difficulty ${t.difficulty}`, formatMinutes(t.est_minutes)];
  if (t.course) bits.unshift(t.course);
  if (t.flagged) bits.push("flagged difficult");
  return bits.join(" · ");
}

export function completionLine(c: number | null): string {
  return c === null ? "Nothing was planned this week." : `${Math.round(c * 100)}% of planned minutes done`;
}

const MINUTES_KEY = "seshat-plan-minutes";
/** Your usual minutes per weekday, remembered on this device only. Falls back to the defaults on anything odd. */
export function loadMinutes(storage: Pick<Storage, "getItem"> | undefined = safeStorage()): Record<string, number> {
  try {
    const raw = storage?.getItem(MINUTES_KEY);
    const obj = raw ? JSON.parse(raw) : null;
    const out = { ...DEFAULT_MINUTES };
    if (obj && typeof obj === "object") for (const d of WEEKDAYS) if (Number.isInteger(obj[d]) && obj[d] >= 0 && obj[d] <= 600) out[d] = obj[d];
    return out;
  } catch {
    return { ...DEFAULT_MINUTES };
  }
}
export function saveMinutes(m: Record<string, number>, storage: Pick<Storage, "setItem"> | undefined = safeStorage()): void {
  try {
    storage?.setItem(MINUTES_KEY, JSON.stringify(m));
  } catch {
    /* storage unavailable: the plan still works, the numbers just are not remembered */
  }
}
function safeStorage(): Storage | undefined {
  try {
    return typeof window !== "undefined" ? window.localStorage : undefined;
  } catch {
    return undefined;
  }
}
