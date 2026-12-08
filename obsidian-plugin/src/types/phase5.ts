// Phase 5: spaced repetition, revision analytics and the study planner (mirrors engine/app/api/{srs,planner}.py).
import type { Rating, StudySourceRef } from "./index";

// ------------------------------------------------------------------ spaced repetition
export type SrsKind = "new" | "learning" | "young" | "mature";
export interface SrsPreview { interval_days: number; label: string }
export interface SrsCard {
  card_id: string;
  deck_id: string;
  deck: string;
  front: string;
  back: string;
  hint: string | null;
  topic: string;
  sources: StudySourceRef[];
  state: SrsKind;
  reviews: number;
  lapses: number;
  ease: number;
  interval_days: number;
  due: string | null;
  overdue_days: number;
  preview: Record<Rating, SrsPreview>;
}
export interface SrsQueue {
  counts: { learning: number; review: number; new: number; new_waiting: number; new_introduced_today: number; total_due: number };
  cards: SrsCard[];
  generated_at: string;
}
export interface SrsReviewResult { card_id: string; state: SrsKind; due: string | null; interval_days: number; interval_label: string; ease: number; lapses: number; leech: boolean }
export interface SrsSummary {
  cards: number;
  kinds: Record<SrsKind, number>;
  due_now: number;
  due_today: number;
  overdue: number;
  new_available_today: number;
  reviewed_today: number;
  retention: { window_days: number; reviews: number; rate: number | null };
  forecast: { date: string; due: number }[];
  leeches: number;
}

// ---------------------------------------------------------------------------- analytics
export interface DayActivity { date: string; reviews: number; quiz_answers: number; exams: number; total: number }
export interface TopicMastery {
  topic: string;
  mastery: number | null;
  signals: { quiz_accuracy?: number; exam_accuracy?: number; card_recall?: number };
  evidence: { quiz_answers: number; exam_marks: number; card_reviews: number };
  cards_due: number;
  weak: boolean;
}
export interface WeekTotals { reviews: number; quiz_answers: number; exams: number; active_days: number }
export interface AnalyticsOverview {
  generated_at: string;
  days: number;
  streak: { current: number; longest: number; active_today: boolean; at_risk: boolean };
  daily: DayActivity[];
  this_week: WeekTotals;
  previous_week: WeekTotals;
  lifetime: { reviews: number; quiz_answers: number; exams: number; active_days: number };
  retention: { window_days: number; reviews: number; rate: number | null };
  quiz_accuracy_weekly: { from: string; to: string; answers: number; accuracy: number | null }[];
  exam_trend: { id: string; title: string; percent: number; submitted_at: string }[];
  topics: TopicMastery[];
  focus: TopicMastery[];
  notes: string[];
}

// ------------------------------------------------------------------------------ planner
export type TopicStatus = "todo" | "in_progress" | "done";
export type SessionStatus = "planned" | "done" | "skipped";
export interface PlanTopic {
  id: string; title: string; course: string; note_path: string; priority: number; difficulty: number;
  est_minutes: number; flagged: boolean; status: TopicStatus; created_at: string; completed_at: string | null;
}
export interface PlanTopicInput { title: string; course?: string; note_path?: string; priority?: number; difficulty?: number; est_minutes?: number; flagged?: boolean }
export interface PlanExam { id: string; title: string; course: string; exam_date: string }
export interface PlanSession {
  id: string; topic_id: string | null; kind: "study" | "review"; day: string; minutes: number; status: SessionStatus;
  actual_minutes: number | null; generated: number; topic_title: string | null; course: string | null; note_path: string | null;
  topic_remaining_minutes?: number | null; suggest_complete?: boolean;
}
export interface PlanPriority {
  topic_id: string; title: string; course: string; note_path: string; status: TopicStatus; score: number;
  components: Record<string, number>; reasons: string[]; done: number; planned: number; remaining: number;
}
export interface GenerateRequest { week_start?: string; tz_offset_minutes: number; minutes_per_day: Record<string, number>; session_minutes: number }
export interface GenerateResult {
  week_start: string; created: PlanSession[]; cleared: number;
  unscheduled: { topic_id: string; title: string; minutes: number }[]; warnings: string[]; note?: string;
}
export interface PlanSchedule { week_start: string; week_end: string; sessions: PlanSession[]; minutes: { planned: number; done: number } }
export interface PlanReport {
  week_start: string; week_end: string;
  sessions: { planned: number; done: number; skipped: number; missed: number };
  minutes: { planned: number; done: number; completion: number | null };
  review_blocks: { planned: number; done: number };
  topics_worked: { title: string; planned: number; done: number }[];
  topics_completed: string[];
  missed_sessions: { id: string; day: string; title: string | null; minutes: number }[];
  activity: { flashcard_reviews: number; quiz_answers: number; exams: number; active_days: number };
  weak_topics: { topic: string; mastery: number | null }[];
  next_focus: { title: string; score: number; reasons: string[] }[];
  notes: string[];
}
