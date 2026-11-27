"use client";

import type { Puzzle, PuzzleProgressStats, PuzzleTrainingMode } from "@/types";
import {
  formatDueLabel,
  getPuzzleStageMeta,
  MiniStatCard,
  type PuzzleStageMeta,
  StagePill,
  TrainingKindPill,
  TrainingModeSelector,
} from "@/components/training/puzzle/puzzleUi";

export function PuzzleHeaderBar({
  puzzle,
  phaseText,
  currentIndex,
  totalCount,
  sessionProgressPercent,
  isCompactLayout,
  isSolving,
  isWrong,
  isCorrect,
  showPlayedMove,
  playedInGameLabel,
  onTogglePlayedMove,
  onOpenAssociatedReview,
}: {
  puzzle: Puzzle;
  phaseText: string;
  currentIndex: number;
  totalCount: number;
  sessionProgressPercent: number;
  isCompactLayout: boolean;
  isSolving: boolean;
  isWrong: boolean;
  isCorrect: boolean;
  showPlayedMove: boolean;
  playedInGameLabel: string;
  onTogglePlayedMove: () => void;
  onOpenAssociatedReview?: () => void;
}) {
  return (
    <div className="flex w-full max-w-[min(680px,calc(100vh-220px))] flex-wrap items-center justify-between gap-2 text-xs">
      <div className="flex flex-wrap items-center gap-2 text-[var(--text-muted)]">
        <span className="font-bold tabular-nums text-[var(--text-primary)]">
          Move {puzzle.move_number}
        </span>
        <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
          <span
            className={`inline-block h-2.5 w-2.5 rounded-full border border-[var(--border)] ${
              puzzle.player_color === "white" ? "bg-[#eae6df]" : "bg-[#191815]"
            }`}
          />
          {puzzle.player_color === "white" ? "White" : "Black"} to play
        </span>
        <span className="rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-2 py-0.5 text-[11px] font-semibold text-[var(--text-secondary)]">
          {phaseText}
        </span>
        <TrainingKindPill puzzle={puzzle} />
        {(puzzle.game_white_username || puzzle.game_black_username) && (
          <button
            type="button"
            onClick={onOpenAssociatedReview}
            disabled={!onOpenAssociatedReview}
            className="rounded-full border border-[var(--green)]/35 bg-[var(--green-dim)] px-2.5 py-0.5 text-[11px] font-bold text-[var(--green)] hover:bg-[var(--green)]/25"
          >
            {puzzle.game_white_username ?? "?"} vs {puzzle.game_black_username ?? "?"}
          </button>
        )}
      </div>

      <div className={`flex items-center gap-2 ${isCompactLayout ? "w-full justify-between" : ""}`}>
        <div className="flex items-center gap-2">
          <span className="text-[11px] tabular-nums text-[var(--text-muted)]">
            {currentIndex + 1} / {totalCount}
          </span>
          <div className="h-1.5 w-20 overflow-hidden rounded-full bg-[#292622]">
            <div
              style={{ width: `${sessionProgressPercent}%` }}
              className="h-full bg-gradient-to-r from-[var(--green)] to-[var(--accent)]"
            />
          </div>
        </div>

        {isSolving && (
          <span className="rounded-md border border-[var(--accent)]/30 bg-[var(--accent-dim)] px-2.5 py-0.5 text-[11px] font-bold text-[var(--accent)]">
            Your turn
          </span>
        )}
        {isWrong && (
          <span className="rounded-md border border-[var(--red)]/35 bg-[var(--red-dim)] px-2.5 py-0.5 text-[11px] font-bold text-[var(--red)]">
            Try again
          </span>
        )}
        {isCorrect && (
          <span className="rounded-md border border-[var(--green)]/35 bg-[var(--green-dim)] px-2.5 py-0.5 text-[11px] font-bold text-[var(--green)]">
            Solved!
          </span>
        )}
        {puzzle.blunder_move && (
          <button
            type="button"
            onClick={onTogglePlayedMove}
            className="rounded-md border border-[var(--border)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-semibold text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            {showPlayedMove ? `Played: ${playedInGameLabel}` : "Show blunder"}
          </button>
        )}
      </div>
    </div>
  );
}

export function PuzzleRouteList({
  puzzles,
  currentIndex,
  ratedIds,
  phaseLabel,
  onSelectIndex,
}: {
  puzzles: Puzzle[];
  currentIndex: number;
  ratedIds: Set<string>;
  phaseLabel: (phase: string) => string;
  onSelectIndex: (index: number) => void;
}) {
  return (
    <>
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3.5 py-2.5">
        <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
          Route ({puzzles.length})
        </span>
        <span className="text-[11px] tabular-nums text-[var(--text-muted)]">
          {puzzles.length - ratedIds.size} left
        </span>
      </div>
      <div className="flex-1 overflow-y-auto divide-y divide-[var(--border-subtle)]">
        {puzzles.map((puzzle, idx) => {
          const isDone = ratedIds.has(puzzle.id);
          const isCurrent = idx === currentIndex;
          const stage = getPuzzleStageMeta(puzzle);
          const dueLabel = formatDueLabel(puzzle.srs_due_at);
          return (
            <button
              key={puzzle.id}
              type="button"
              onClick={() => onSelectIndex(idx)}
              className={`flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left transition ${
                isCurrent ? "bg-[var(--bg-elevated)]" : "hover:bg-[var(--bg-hover)]/40"
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full shrink-0 ${
                  isDone ? "bg-[var(--green)]" : isCurrent ? "bg-[var(--accent)]" : "bg-[#4d4840]"
                }`}
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className={`text-xs ${isCurrent ? "font-bold text-[var(--text-primary)]" : "text-[var(--text-secondary)]"}`}>
                    Move {puzzle.move_number}
                  </span>
                  {!isDone && <StagePill stage={stage} compact />}
                  {dueLabel && !isDone && (
                    <span className="ml-auto text-[10px] text-[var(--text-muted)]">{dueLabel}</span>
                  )}
                </div>
                <div className="mt-0.5 truncate text-[11px] text-[var(--text-muted)] capitalize">
                  {phaseLabel(puzzle.phase)} · {puzzle.player_color}
                  {puzzle.game_white_username ? ` · vs ${puzzle.player_color === "white" ? puzzle.game_black_username : puzzle.game_white_username}` : ""}
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </>
  );
}

export function PuzzleProgressSection({
  progressStats,
  trainingMode,
  onTrainingModeChange,
  sessionSolvedCount,
  sessionProgressPercent,
  routeSummary,
  currentStage,
  phaseTitle,
  currentReason,
  focusCards,
  compactModeSelector,
}: {
  progressStats: PuzzleProgressStats | null;
  trainingMode: PuzzleTrainingMode;
  onTrainingModeChange: (mode: PuzzleTrainingMode) => void;
  sessionSolvedCount: number;
  sessionProgressPercent: number;
  routeSummary: string;
  currentStage: PuzzleStageMeta;
  phaseTitle: string;
  currentReason: string;
  focusCards: Array<{ label: string; value: string | number }>;
  compactModeSelector?: boolean;
}) {
  if (!progressStats) return null;

  return (
    <div className="flex flex-col gap-3 border-b border-[var(--border-subtle)] p-3.5">
      <div className="flex flex-col gap-1.5">
        <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
          Training Mode
        </div>
        <TrainingModeSelector
          mode={trainingMode}
          onChange={onTrainingModeChange}
          compact={compactModeSelector}
        />
      </div>

      <div className="rounded-xl border border-[var(--accent)]/25 bg-gradient-to-br from-[var(--accent-dim)] to-transparent p-3 flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
              Session Progress
            </div>
            <div className="text-sm font-extrabold text-[var(--text-primary)]">
              {sessionSolvedCount} solved this session
            </div>
          </div>
          <StagePill stage={currentStage} compact />
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#292622]">
          <div
            style={{ width: `${sessionProgressPercent}%` }}
            className="h-full bg-gradient-to-r from-[var(--green)] to-[var(--accent)]"
          />
        </div>
        <div className="text-[11px] text-[var(--text-secondary)]">{routeSummary}</div>
      </div>

      <div className="rounded-xl border border-[var(--border-subtle)] bg-[#141310] p-3 flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <div className="text-xs font-bold capitalize text-[var(--text-primary)]">{phaseTitle}</div>
          <span className="text-[10px] text-[var(--text-muted)]">{currentReason}</span>
        </div>
        <div className="grid grid-cols-2 gap-2">
          {focusCards.map((item) => (
            <MiniStatCard key={item.label} label={item.label} value={item.value} />
          ))}
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2">
        <MiniStatCard label="Review Due" value={progressStats.due_now} />
        <MiniStatCard label="Mastered" value={progressStats.mastered} />
        <MiniStatCard label="Clean %" value={`${Math.round(progressStats.accuracy * 100)}%`} />
      </div>
    </div>
  );
}
