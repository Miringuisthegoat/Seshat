import type { Rating } from "../types";
import type { SrsCard, SrsKind, SrsSummary } from "../types/phase5";

/** Minutes east of UTC (Kenya = 180). The engine uses it so "today" is your today, not UTC's. */
export const tzOffsetMinutes = (): number => -new Date().getTimezoneOffset();

export const KIND_LABELS: Record<SrsKind, string> = { new: "New", learning: "Learning", young: "Review", mature: "Mature" };
export const RATINGS: { rating: Rating; label: string; key: string }[] = [
  { rating: "again", label: "Again", key: "1" },
  { rating: "hard", label: "Hard", key: "2" },
  { rating: "good", label: "Good", key: "3" },
  { rating: "easy", label: "Easy", key: "4" },
];
export const KEY_TO_RATING: Record<string, Rating> = Object.fromEntries(RATINGS.map((r) => [r.key, r.rating]));

export function ratingButtons(card: SrsCard) {
  return RATINGS.map((r) => ({ ...r, interval: card.preview?.[r.rating]?.label ?? "" }));
}

export function retentionLine(r: SrsSummary["retention"]): string {
  if (r.rate === null) return `Not enough reviews yet (needs reviews of cards you have already learned, last ${r.window_days} days).`;
  return `${Math.round(r.rate * 100)}% of ${r.reviews} reviews in the last ${r.window_days} days were remembered.`;
}

export function dueLine(s: SrsSummary): string {
  if (!s.cards) return "No flashcards yet. Make a deck in the Flashcards tab and it appears here.";
  const parts = [`${s.due_now} due now`, `${s.new_available_today} new available today`];
  if (s.overdue) parts.push(`${s.overdue} overdue by a day or more`);
  return parts.join(" · ");
}

/** Bar heights (0-100) for the forecast, scaled to the busiest day. Zero stays zero so an empty day looks empty. */
export function barHeights(values: number[]): number[] {
  const max = Math.max(0, ...values);
  return values.map((v) => (max === 0 || v === 0 ? 0 : Math.max(8, Math.round((v / max) * 100))));
}

export function weekdayShort(iso: string): string {
  return new Date(iso + "T12:00:00").toLocaleDateString(undefined, { weekday: "short" });
}

/**
 * One sitting. Cards come from the engine's queue; "Again" puts a card back at the end of THIS sitting so you see it
 * again before you finish. The engine already scheduled it for 10 minutes later; this is just so you can finish it now.
 */
export class ReviewSession {
  private queue: SrsCard[];
  readonly counts: Record<Rating, number> = { again: 0, hard: 0, good: 0, easy: 0 };
  readonly total: number;
  reviewed = 0;
  leeches: SrsCard[] = [];

  constructor(cards: SrsCard[]) {
    this.queue = [...cards];
    this.total = cards.length;
  }
  get current(): SrsCard | null {
    return this.queue[0] ?? null;
  }
  get done(): boolean {
    return this.queue.length === 0;
  }
  get remaining(): number {
    return this.queue.length;
  }
  /** Call after the engine accepted the rating. */
  rated(rating: Rating, leech: boolean): void {
    const card = this.queue.shift();
    if (!card) return;
    this.counts[rating]++;
    this.reviewed++;
    if (leech && !this.leeches.some((c) => c.card_id === card.card_id)) this.leeches.push(card);
    if (rating === "again") this.queue.push(card);
  }
  summary(): string {
    const c = this.counts;
    return `${this.reviewed} reviews: ${c.again} again · ${c.hard} hard · ${c.good} good · ${c.easy} easy`;
  }
}
