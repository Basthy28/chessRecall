import {
  createEmptyCard,
  fsrs,
  Rating,
  State,
  type Card,
  type Grade,
} from "ts-fsrs";
import type { FsrsFields, FsrsRatingChoice } from "@/types";

const scheduler = fsrs({
  request_retention: 0.9,
  maximum_interval: 180,
  enable_fuzz: true,
  enable_short_term: true,
  learning_steps: ["1m", "10m"],
  relearning_steps: ["10m"],
});

export interface FsrsDbRowLike {
  times_seen?: number | null;
  times_correct?: number | null;
  srs_due_at?: string | null;
  srs_ease?: number | null;
  last_reviewed_at?: string | null;
  fsrs_state?: number | null;
  fsrs_stability?: number | null;
  fsrs_difficulty?: number | null;
  fsrs_elapsed_days?: number | null;
  fsrs_scheduled_days?: number | null;
  fsrs_reps?: number | null;
  fsrs_lapses?: number | null;
  fsrs_learning_steps?: number | null;
}

export function choiceToGrade(choice: FsrsRatingChoice): Grade {
  switch (choice) {
    case "again":
      return Rating.Again;
    case "hard":
      return Rating.Hard;
    case "good":
      return Rating.Good;
    case "easy":
      return Rating.Easy;
  }
}

export function choiceToNumericRating(choice: FsrsRatingChoice): 1 | 2 | 3 | 4 {
  switch (choice) {
    case "again":
      return 1;
    case "hard":
      return 2;
    case "good":
      return 3;
    case "easy":
      return 4;
  }
}

export function cardFromDbRow(row: FsrsDbRowLike, now = new Date()): Card {
  const reps = Number(row.fsrs_reps ?? 0);
  const timesSeen = Number(row.times_seen ?? 0);

  // Brand-new unseen item
  if (reps === 0 && timesSeen === 0) {
    return createEmptyCard(now);
  }

  // Legacy SM-2 migration: synthesize a reasonable FSRS card from existing SM-2 fields
  if (reps === 0 && timesSeen > 0) {
    const due = row.srs_due_at ? new Date(row.srs_due_at) : now;
    const lastReview = row.last_reviewed_at ? new Date(row.last_reviewed_at) : now;
    const scheduledDays = Math.max(
      1,
      Math.round((due.getTime() - lastReview.getTime()) / 86_400_000)
    );
    const ease = Number(row.srs_ease ?? 2.5);
    const difficulty = Math.max(1, Math.min(10, 10 - (ease - 1.3) * 4));
    const stability = Math.max(0.5, scheduledDays);
    return {
      due,
      stability,
      difficulty,
      elapsed_days: Math.max(0, Math.round((now.getTime() - lastReview.getTime()) / 86_400_000)),
      scheduled_days: scheduledDays,
      learning_steps: 0,
      reps: timesSeen,
      lapses: Math.max(0, timesSeen - Number(row.times_correct ?? 0)),
      state: State.Review,
      last_review: lastReview,
    };
  }

  const rawState = Number(row.fsrs_state ?? 0);
  const state: State =
    rawState === State.Learning || rawState === State.Review || rawState === State.Relearning
      ? rawState
      : State.New;

  return {
    due: row.srs_due_at ? new Date(row.srs_due_at) : now,
    stability: Math.max(0, Number(row.fsrs_stability ?? 0)),
    difficulty: Math.max(1, Math.min(10, Number(row.fsrs_difficulty ?? 5))),
    elapsed_days: Math.max(0, Number(row.fsrs_elapsed_days ?? 0)),
    scheduled_days: Math.max(0, Number(row.fsrs_scheduled_days ?? 0)),
    learning_steps: Math.max(0, Number(row.fsrs_learning_steps ?? 0)),
    reps,
    lapses: Math.max(0, Number(row.fsrs_lapses ?? 0)),
    state,
    last_review: row.last_reviewed_at ? new Date(row.last_reviewed_at) : undefined,
  };
}

export function formatIntervalCompact(due: Date, now: Date): string {
  const diffMs = Math.max(60_000, due.getTime() - now.getTime());
  const mins = Math.round(diffMs / 60_000);
  if (mins < 60) return `${mins}m`;
  const hours = Math.round(diffMs / 3_600_000);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(diffMs / 86_400_000);
  if (days < 30) return `${days}d`;
  const months = Math.round(days / 30);
  return `${months}mo`;
}

export function previewFsrsIntervals(
  row: FsrsDbRowLike,
  now = new Date()
): Record<FsrsRatingChoice, string> {
  const card = cardFromDbRow(row, now);
  const record = scheduler.repeat(card, now);
  return {
    again: formatIntervalCompact(record[Rating.Again].card.due, now),
    hard: formatIntervalCompact(record[Rating.Hard].card.due, now),
    good: formatIntervalCompact(record[Rating.Good].card.due, now),
    easy: formatIntervalCompact(record[Rating.Easy].card.due, now),
  };
}

export function computeNextFsrsState(
  row: FsrsDbRowLike,
  choice: FsrsRatingChoice,
  options?: { revealed?: boolean; mistakes?: number; now?: Date }
): {
  fields: FsrsFields;
  srs_due_at: string;
  srs_ease: number;
  earnedCorrect: number;
} {
  const now = options?.now ?? new Date();
  const revealed = options?.revealed === true;
  const mistakes = Math.max(0, Math.floor(options?.mistakes ?? 0));

  // If the user revealed the solution or made multiple mistakes, cap effective grade
  let effectiveChoice: FsrsRatingChoice = choice;
  if (revealed) {
    effectiveChoice = "again";
  } else if (mistakes > 0 && (choice === "easy" || choice === "good")) {
    effectiveChoice = mistakes >= 2 ? "again" : "hard";
  }

  const card = cardFromDbRow(row, now);
  const next = scheduler.next(card, now, choiceToGrade(effectiveChoice)).card;

  // Map difficulty [1..10] inversely into legacy ease [1.3..3.0] for UI consistency
  const compatEase = Number(
    Math.max(1.3, Math.min(3.0, 3.0 - ((next.difficulty - 1) / 9) * 1.7)).toFixed(4)
  );

  return {
    fields: {
      fsrs_state: next.state,
      fsrs_stability: Number(next.stability.toFixed(4)),
      fsrs_difficulty: Number(next.difficulty.toFixed(4)),
      fsrs_elapsed_days: next.elapsed_days,
      fsrs_scheduled_days: next.scheduled_days,
      fsrs_reps: next.reps,
      fsrs_lapses: next.lapses,
      fsrs_learning_steps: next.learning_steps,
    },
    srs_due_at: next.due.toISOString(),
    srs_ease: compatEase,
    earnedCorrect: !revealed && mistakes === 0 && choice !== "again" ? 1 : 0,
  };
}
