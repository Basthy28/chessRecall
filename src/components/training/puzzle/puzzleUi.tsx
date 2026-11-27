"use client";

import type { Puzzle, PuzzleTrainingMode } from "@/types";

export type PuzzleStageMeta = {
  label: string;
  note: string;
  color: string;
  bg: string;
  border: string;
};

export type PuzzleTrainingKindMeta = {
  label: string;
  color: string;
  bg: string;
  border: string;
};

export function formatDueLabel(value: string | null): string | null {
  if (!value) return null;
  const diffMs = new Date(value).getTime() - Date.now();
  const absMs = Math.abs(diffMs);

  if (absMs < 15 * 60_000) return "Due now";
  const mins = Math.round(absMs / 60_000);
  if (mins < 60) return diffMs < 0 ? `${mins}m overdue` : `In ${mins}m`;
  const hours = Math.round(absMs / 3_600_000);
  if (hours < 24) return diffMs < 0 ? `${hours}h overdue` : `In ${hours}h`;
  const days = Math.round(absMs / 86_400_000);
  return diffMs < 0 ? `${days}d overdue` : `In ${days}d`;
}

export function getPuzzleStageMeta(puzzle: Puzzle): PuzzleStageMeta {
  const seen = puzzle.times_seen ?? 0;
  const correct = puzzle.times_correct ?? 0;
  const accuracy = seen > 0 ? correct / seen : 0;

  if (seen === 0) {
    return {
      label: "Fresh",
      note: "New motif from your games",
      color: "var(--accent)",
      bg: "var(--accent-dim)",
      border: "rgba(212,175,99,0.35)",
    };
  }
  if (correct === 0 || accuracy < 0.35) {
    return {
      label: "Repair",
      note: "Needs clean repetition",
      color: "var(--orange)",
      bg: "var(--orange-dim)",
      border: "rgba(224,138,60,0.35)",
    };
  }
  if (seen < 3 || accuracy < 0.75) {
    return {
      label: "Learning",
      note: "Building pattern memory",
      color: "var(--green)",
      bg: "var(--green-dim)",
      border: "rgba(129,182,76,0.35)",
    };
  }
  if (puzzle.srs_ease >= 2.7 && accuracy >= 0.85 && correct >= 3) {
    return {
      label: "Mastery",
      note: "Long-term check",
      color: "var(--teal)",
      bg: "var(--teal-dim)",
      border: "rgba(69,169,150,0.35)",
    };
  }
  return {
    label: "Reinforce",
    note: "Scheduled review",
    color: "var(--blue)",
    bg: "rgba(106,163,216,0.14)",
    border: "rgba(106,163,216,0.35)",
  };
}

export function getPuzzleTrainingKindMeta(puzzle: Puzzle): PuzzleTrainingKindMeta {
  if (puzzle.training_kind === "practice") {
    return {
      label: "Practice",
      color: "var(--blue)",
      bg: "rgba(106,163,216,0.14)",
      border: "rgba(106,163,216,0.35)",
    };
  }
  return {
    label: "Strict",
    color: "var(--accent)",
    bg: "var(--accent-dim)",
    border: "rgba(212,175,99,0.35)",
  };
}

export function getPuzzleReason(puzzle: Puzzle, stage: PuzzleStageMeta): string {
  if (puzzle.times_seen === 0) return "Fresh extraction";
  if (puzzle.times_correct === 0) return "Not solved cleanly yet";
  return stage.note;
}

export function MiniStatCard({
  label,
  value,
  title,
}: {
  label: string;
  value: string | number;
  title?: string;
}) {
  return (
    <div
      title={title}
      className="rounded-lg border border-[var(--border-subtle)] bg-[#191815] px-2 py-2 text-center"
    >
      <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
        {label}
      </div>
      <div className="mt-0.5 text-sm font-extrabold tabular-nums text-[var(--text-primary)]">
        {value}
      </div>
    </div>
  );
}

export function StagePill({ stage, compact = false }: { stage: PuzzleStageMeta; compact?: boolean }) {
  return (
    <span
      style={{ background: stage.bg, borderColor: stage.border, color: stage.color }}
      className={`inline-flex items-center rounded-full border font-bold whitespace-nowrap ${
        compact ? "px-1.5 py-0.5 text-[10px]" : "px-2 py-0.5 text-[11px]"
      }`}
    >
      {stage.label}
    </span>
  );
}

export function TrainingKindPill({ puzzle, compact = false }: { puzzle: Puzzle; compact?: boolean }) {
  const meta = getPuzzleTrainingKindMeta(puzzle);
  return (
    <span
      style={{ background: meta.bg, borderColor: meta.border, color: meta.color }}
      className={`inline-flex items-center rounded-full border font-bold whitespace-nowrap ${
        compact ? "px-1.5 py-0.5 text-[10px]" : "px-2 py-0.5 text-[11px]"
      }`}
    >
      {meta.label}
    </span>
  );
}

export const TRAINING_MODE_OPTIONS: Array<{
  key: PuzzleTrainingMode;
  label: string;
  description: string;
}> = [
  { key: "mixed", label: "Mixed", description: "Due first, then weak spots, then new." },
  { key: "review", label: "Due Review", description: "Only FSRS due positions." },
  { key: "new", label: "New", description: "Unseen puzzles." },
  { key: "weak", label: "Weak Spots", description: "Puzzles with lapses or low accuracy." },
];

export function TrainingModeSelector({
  mode,
  onChange,
  compact = false,
}: {
  mode: PuzzleTrainingMode;
  onChange: (mode: PuzzleTrainingMode) => void;
  compact?: boolean;
}) {
  return (
    <div className={`grid gap-1.5 ${compact ? "grid-cols-2" : "grid-cols-4"}`}>
      {TRAINING_MODE_OPTIONS.map((option) => {
        const active = option.key === mode;
        return (
          <button
            key={option.key}
            type="button"
            title={option.description}
            onClick={() => onChange(option.key)}
            className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-bold transition ${
              active
                ? "border-[var(--accent)]/45 bg-[var(--accent-dim)] text-[var(--accent)]"
                : "border-[var(--border-subtle)] bg-[#141310] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
