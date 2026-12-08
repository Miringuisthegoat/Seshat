import type { AnalyticsOverview, TopicMastery, WeekTotals } from "../types/phase5";

export function streakLine(s: AnalyticsOverview["streak"]): string {
  if (s.current === 0) return s.longest ? `No streak right now (longest was ${s.longest} day${s.longest === 1 ? "" : "s"}).` : "No streak yet. Study today to start one.";
  const base = `${s.current}-day streak`;
  return s.at_risk ? `${base}. Study today to keep it going.` : base + (s.longest > s.current ? ` (longest ${s.longest})` : " (your longest)");
}

export const weekTotal = (w: WeekTotals) => w.reviews + w.quiz_answers + w.exams;

export function weekCompare(a: WeekTotals, b: WeekTotals): string {
  const x = weekTotal(a);
  const y = weekTotal(b);
  if (!x && !y) return "No activity in the last two weeks.";
  if (!y) return `${x} items this week; nothing the week before.`;
  const d = x - y;
  const trend = d === 0 ? "the same as" : d > 0 ? `${d} more than` : `${-d} fewer than`;
  return `${x} items this week (${a.active_days} active days), ${trend} last week (${y}).`;
}

export const masteryClass = (m: number | null): string => (m === null ? "is-unknown" : m < 0.6 ? "is-weak" : m < 0.8 ? "is-mid" : "is-strong");
export const masteryText = (t: TopicMastery): string => (t.mastery === null ? "not enough results yet" : `${Math.round(t.mastery * 100)}%`);

export function evidenceText(t: TopicMastery): string {
  const e = t.evidence;
  const bits: string[] = [];
  if (e.quiz_answers) bits.push(`${e.quiz_answers} quiz answers`);
  if (e.exam_marks) bits.push(`${e.exam_marks} exam marks`);
  if (e.card_reviews) bits.push(`${e.card_reviews} card reviews`);
  if (t.cards_due) bits.push(`${t.cards_due} cards due`);
  return bits.join(", ");
}

export function activityTitle(d: { date: string; reviews: number; quiz_answers: number; exams: number }): string {
  return `${d.date}: ${d.reviews} card reviews, ${d.quiz_answers} quiz answers, ${d.exams} exams`;
}
