import { beforeEach, describe, expect, it } from "vitest";
import { KEY_TO_RATING, ReviewSession, barHeights, dueLine, ratingButtons, retentionLine } from "../src/components/review";
import { addDays, completionLine, formatMinutes, groupByDay, isIsoDate, loadMinutes, mondayOf, parseMinutes, saveMinutes, sessionTitle, topicMeta } from "../src/components/plan";
import { masteryClass, masteryText, streakLine, weekCompare, evidenceText } from "../src/components/analytics";
import type { PlanSession, PlanTopic, SrsCard, SrsSummary } from "../src/types/phase5";

const card = (id: string, extra: Partial<SrsCard> = {}): SrsCard => ({
  card_id: id, deck_id: "d", deck: "Deck", front: `front ${id}`, back: `back ${id}`, hint: null, topic: "Paging", sources: [], state: "new", reviews: 0, lapses: 0,
  ease: 2.5, interval_days: 0, due: null, overdue_days: 0,
  preview: { again: { interval_days: 0.007, label: "10m" }, hard: { interval_days: 1, label: "1d" }, good: { interval_days: 1, label: "1d" }, easy: { interval_days: 3, label: "3d" } }, ...extra,
});

describe("review logic", () => {
  it("maps keys 1-4 to ratings and shows each button's next interval", () => {
    expect(KEY_TO_RATING).toEqual({ "1": "again", "2": "hard", "3": "good", "4": "easy" });
    expect(ratingButtons(card("a")).map((b) => `${b.label} ${b.interval}`)).toEqual(["Again 10m", "Hard 1d", "Good 1d", "Easy 3d"]);
  });
  it("a sitting walks the queue, counts ratings and ends when empty", () => {
    const s = new ReviewSession([card("a"), card("b")]);
    expect(s.current?.card_id).toBe("a");
    s.rated("good", false);
    expect(s.current?.card_id).toBe("b");
    s.rated("easy", false);
    expect(s.done).toBe(true);
    expect(s.summary()).toBe("2 reviews: 0 again · 0 hard · 1 good · 1 easy");
  });
  it("Again puts the card back at the end of this sitting, once per Again", () => {
    const s = new ReviewSession([card("a"), card("b")]);
    s.rated("again", false);
    expect(s.remaining).toBe(2);
    expect(s.current?.card_id).toBe("b");
    s.rated("good", false);
    expect(s.current?.card_id).toBe("a");
    s.rated("good", false);
    expect(s.done).toBe(true);
    expect(s.reviewed).toBe(3);
    expect(s.counts.again).toBe(1);
  });
  it("collects leeches once and ignores ratings on an empty queue", () => {
    const s = new ReviewSession([card("a")]);
    s.rated("again", true);
    s.rated("again", true);
    expect(s.leeches.map((c) => c.card_id)).toEqual(["a"]);
    const e = new ReviewSession([]);
    e.rated("good", false);
    expect(e.reviewed).toBe(0);
  });
  it("does not mutate the cards it was given", () => {
    const cards = [card("a")];
    new ReviewSession(cards).rated("good", false);
    expect(cards).toHaveLength(1);
  });
  it("describes retention honestly, including when there is none yet", () => {
    expect(retentionLine({ window_days: 30, reviews: 0, rate: null })).toContain("Not enough reviews yet");
    expect(retentionLine({ window_days: 30, reviews: 20, rate: 0.85 })).toBe("85% of 20 reviews in the last 30 days were remembered.");
  });
  it("due line covers empty, normal and overdue", () => {
    const s = { cards: 0 } as SrsSummary;
    expect(dueLine(s)).toContain("No flashcards yet");
    expect(dueLine({ cards: 5, due_now: 3, new_available_today: 2, overdue: 0 } as SrsSummary)).toBe("3 due now · 2 new available today");
    expect(dueLine({ cards: 5, due_now: 3, new_available_today: 2, overdue: 1 } as SrsSummary)).toContain("1 overdue");
  });
  it("bar heights: empty days stay empty, busiest day is full, small values stay visible", () => {
    expect(barHeights([0, 0])).toEqual([0, 0]);
    expect(barHeights([0, 1, 100])).toEqual([0, 8, 100]);
    expect(barHeights([])).toEqual([]);
  });
});

describe("plan logic", () => {
  it("formats minutes", () => {
    expect([5, 60, 90, 125].map(formatMinutes)).toEqual(["5m", "1h", "1h 30m", "2h 5m"]);
  });
  it("parses minutes strictly", () => {
    expect([parseMinutes("45"), parseMinutes(" 0 "), parseMinutes("600"), parseMinutes("601"), parseMinutes("-5"), parseMinutes("4.5"), parseMinutes(""), parseMinutes("abc")]).toEqual([45, 0, 600, null, null, null, null, null]);
  });
  it("validates ISO dates including impossible ones", () => {
    expect([isIsoDate("2026-12-07"), isIsoDate("2026-02-30"), isIsoDate("12/07/2026"), isIsoDate("")]).toEqual([true, false, false, false]);
  });
  it("adds days across month and year ends", () => {
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });
  it("finds Monday for any day of the week, including Sunday", () => {
    expect(mondayOf(new Date(2026, 11, 7))).toBe("2026-12-07");
    expect(mondayOf(new Date(2026, 11, 10))).toBe("2026-12-07");
    expect(mondayOf(new Date(2026, 11, 13))).toBe("2026-12-07");
    expect(mondayOf(new Date(2026, 11, 14))).toBe("2026-12-14");
  });
  it("groups sessions into the 7 days of the week and ignores skipped minutes", () => {
    const mk = (day: string, minutes: number, status: PlanSession["status"]): PlanSession => ({ id: day + minutes, topic_id: "t", kind: "study", day, minutes, status, actual_minutes: null, generated: 1, topic_title: "A", course: "", note_path: "" });
    const g = groupByDay([mk("2026-12-07", 30, "planned"), mk("2026-12-07", 20, "skipped"), mk("2026-12-09", 45, "done")], "2026-12-07");
    expect(g.map((d) => d.day)).toEqual(["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"]);
    expect(g[0].minutes).toBe(30);
    expect(g[1].sessions).toEqual([]);
    expect(g[2].minutes).toBe(45);
  });
  it("titles review blocks and deleted topics sensibly", () => {
    const base = { id: "s", topic_id: null, day: "2026-12-07", minutes: 10, status: "planned", actual_minutes: null, generated: 1, course: null, note_path: null } as const;
    expect(sessionTitle({ ...base, kind: "review", topic_title: null })).toBe("Flashcard review");
    expect(sessionTitle({ ...base, kind: "study", topic_title: null })).toBe("(deleted topic)");
  });
  it("describes a topic and the week's completion", () => {
    const t = { priority: 3, difficulty: 4, est_minutes: 90, course: "SIT 101", flagged: true } as PlanTopic;
    expect(topicMeta(t)).toBe("SIT 101 · High priority · Hard · 1h 30m · flagged difficult");
    expect(completionLine(null)).toBe("Nothing was planned this week.");
    expect(completionLine(0.556)).toBe("56% of planned minutes done");
  });
  describe("remembered minutes", () => {
    const mem = () => {
      const data: Record<string, string> = {};
      return { getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => void (data[k] = v) };
    };
    it("round-trips, and falls back to defaults on bad data", () => {
      const st = mem();
      expect(loadMinutes(st).mon).toBe(60);
      saveMinutes({ mon: 30, tue: 0, wed: 90, thu: 60, fri: 60, sat: 120, sun: 60 }, st);
      expect(loadMinutes(st)).toMatchObject({ mon: 30, tue: 0, sat: 120 });
      st.setItem("seshat-plan-minutes", JSON.stringify({ mon: -5, tue: "lots", wed: 9999, thu: 45 }));
      expect(loadMinutes(st)).toMatchObject({ mon: 60, tue: 60, wed: 60, thu: 45 });
      st.setItem("seshat-plan-minutes", "not json");
      expect(loadMinutes(st).mon).toBe(60);
    });
    it("never throws when storage is missing or broken", () => {
      expect(loadMinutes({ getItem: () => { throw new Error("denied"); } }).mon).toBe(60);
      expect(() => saveMinutes({ mon: 1 }, { setItem: () => { throw new Error("full"); } })).not.toThrow();
    });
  });
});

describe("analytics logic", () => {
  const streak = (c: number, longest: number, risk = false) => ({ current: c, longest, active_today: !risk && c > 0, at_risk: risk });
  it("describes streaks", () => {
    expect(streakLine(streak(0, 0))).toContain("No streak yet");
    expect(streakLine(streak(0, 3))).toBe("No streak right now (longest was 3 days).");
    expect(streakLine(streak(4, 4))).toBe("4-day streak (your longest)");
    expect(streakLine(streak(4, 9))).toBe("4-day streak (longest 9)");
    expect(streakLine(streak(4, 9, true))).toBe("4-day streak. Study today to keep it going.");
  });
  it("compares weeks without dividing by zero", () => {
    const w = (n: number, d = 1) => ({ reviews: n, quiz_answers: 0, exams: 0, active_days: d });
    expect(weekCompare(w(0, 0), w(0, 0))).toBe("No activity in the last two weeks.");
    expect(weekCompare(w(5), w(0, 0))).toBe("5 items this week; nothing the week before.");
    expect(weekCompare(w(10, 3), w(4))).toBe("10 items this week (3 active days), 6 more than last week (4).");
    expect(weekCompare(w(3), w(5))).toContain("2 fewer than");
    expect(weekCompare(w(5), w(5))).toContain("the same as");
  });
  it("classes mastery and words missing evidence", () => {
    expect([null, 0.3, 0.7, 0.9].map(masteryClass)).toEqual(["is-unknown", "is-weak", "is-mid", "is-strong"]);
    const t = { topic: "P", mastery: null, signals: {}, evidence: { quiz_answers: 0, exam_marks: 0, card_reviews: 1 }, cards_due: 2, weak: false };
    expect(masteryText(t)).toBe("not enough results yet");
    expect(evidenceText(t)).toBe("1 card reviews, 2 cards due");
  });
});
