"use client";

import { useEffect, useState } from "react";
import { ArrowRight, BookMarked, Flame, Puzzle } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { getClientAuthHeaders } from "@/lib/supabase";
import { getAllViewerUsernames, readLinkedAccounts } from "@/lib/linkedAccounts";
import { usePreferences } from "@/lib/preferences";
import type { Game, GameResult, InsightsData, PuzzlePhase, PuzzleTrainingMode, Repertoire } from "@/types";

export type AppNavTab = "overview" | "puzzles" | "repertoire" | "games" | "insights";

interface OverviewDashboardProps {
  onNavigate: (tab: AppNavTab) => void;
  onOpenGameReview: (target: { gameId: string; sidebarTab?: "engine" | "report" }) => void;
  onDrillPuzzles: (filter: {
    mode?: PuzzleTrainingMode;
    phase?: PuzzlePhase | "all";
    motif?: string;
    opening?: string;
    color?: "white" | "black" | "all";
  }) => void;
  onBrowseGames: (filter: {
    opening?: string;
    result?: GameResult | "all";
    color?: "white" | "black" | "all";
  }) => void;
  onOpenOpeningMistakes: (filter?: { opening?: string; color?: "white" | "black" | "all" }) => void;
}

const overviewCache = new Map<
  string,
  { insights: InsightsData | null; repertoires: Repertoire[]; recentGames: Game[] }
>();

export default function OverviewDashboard({
  onNavigate,
  onOpenGameReview,
  onDrillPuzzles,
  onBrowseGames,
  onOpenOpeningMistakes,
}: OverviewDashboardProps) {
  const { userId } = useAuth();
  const [prefs] = usePreferences();
  const initialKey = `${userId ?? "anon"}|${getAllViewerUsernames(readLinkedAccounts()).join(",")}`;
  const cachedInit = overviewCache.get(initialKey);
  const [insights, setInsights] = useState<InsightsData | null>(() => cachedInit?.insights ?? null);
  const [repertoires, setRepertoires] = useState<Repertoire[]>(() => cachedInit?.repertoires ?? []);
  const [recentGames, setRecentGames] = useState<Game[]>(() => cachedInit?.recentGames ?? []);
  const [loading, setLoading] = useState(() => !cachedInit);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    const onRefresh = () => setReloadTick((n) => n + 1);
    window.addEventListener("chessrecall:progress-updated", onRefresh);
    window.addEventListener("focus", onRefresh);
    return () => {
      window.removeEventListener("chessrecall:progress-updated", onRefresh);
      window.removeEventListener("focus", onRefresh);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      const viewers = getAllViewerUsernames(readLinkedAccounts()).join(",");
      const key = `${userId ?? "anon"}|${viewers}`;
      const hit = overviewCache.get(key);
      if (hit) {
        setInsights(hit.insights);
        setRepertoires(hit.repertoires);
        setRecentGames(hit.recentGames);
        setLoading(false);
      } else {
        setLoading(true);
      }
      setError(null);
      try {
        const res = await fetch(`/api/insights?viewers=${encodeURIComponent(viewers)}`, {
          headers: await getClientAuthHeaders(),
        });
        if (!res.ok) {
          if (!cancelled) setError("Could not load dashboard metrics.");
          return;
        }
        const json = (await res.json()) as {
          insights?: InsightsData;
          repertoires?: Repertoire[];
          recentGames?: Game[];
        };
        if (!cancelled) {
          const next = {
            insights: json.insights ?? null,
            repertoires: json.repertoires ?? [],
            recentGames: json.recentGames ?? [],
          };
          overviewCache.set(key, next);
          setInsights(next.insights);
          setRepertoires(next.repertoires);
          setRecentGames(next.recentGames);
        }
      } catch {
        if (!cancelled) setError("Network error while loading workspace.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [reloadTick, userId]);

  if (loading && !insights) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-sm text-[var(--text-muted)]">
        Loading workspace…
      </div>
    );
  }

  if (error && !insights) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
        <div className="text-sm text-[var(--red)]">{error}</div>
        <button
          type="button"
          onClick={() => setReloadTick((n) => n + 1)}
          className="rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] px-4 py-2 text-xs font-semibold"
        >
          Retry
        </button>
      </div>
    );
  }

  const s = insights?.summary;
  const dailyPct = Math.min(
    100,
    Math.round(((s?.reviewedToday ?? 0) / Math.max(1, prefs.dailyGoal)) * 100)
  );
  const weakestPhase = [...(insights?.phases ?? [])].sort((a, b) => a.accuracy - b.accuracy)[0];
  const openingPhase = insights?.phases.find((p) => p.phase === "opening");
  const weakestOpening = [...(insights?.openings ?? [])]
    .filter((o) => o.games >= 5)
    .sort((a, b) => a.wins / Math.max(1, a.games) - b.wins / Math.max(1, b.games))[0];
  const totalActionablePuzzles = (s?.puzzlesDue ?? 0) + (s?.puzzlesUnseen ?? 0);
  const winRate =
    s && s.totalGames > 0 ? Math.round((s.wins / s.totalGames) * 100) : 0;

  return (
    <div className="flex flex-1 flex-col gap-5 p-4 sm:p-6 max-w-6xl w-full mx-auto overflow-y-auto">
      {/* Compact Command Header */}
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-sm)]">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-5">
          <div className="max-w-xl">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
              Training Workspace
            </div>
            <h1 className="mt-1 text-xl sm:text-2xl font-extrabold tracking-tight text-[var(--text-primary)]">
              {s
                ? `${totalActionablePuzzles.toLocaleString()} puzzles ready · ${s.repertoireDue} repertoire moves due`
                : "Personal Tactics & Repertoire"}
            </h1>
            <p className="mt-1 text-xs text-[var(--text-secondary)] leading-relaxed">
              {s
                ? `${s.totalGames.toLocaleString()} games synced · ${s.totalPuzzles.toLocaleString()} blunder puzzles (${(s.puzzlesDue ?? 0).toLocaleString()} due, ${(s.puzzlesUnseen ?? 0).toLocaleString()} unseen) · ${repertoires.length} active repertoire${repertoires.length === 1 ? "" : "s"}.`
                : "Link your Lichess or Chess.com account in Games to import your games and generate puzzles."}
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => onNavigate("puzzles")}
                className="inline-flex items-center gap-2 rounded-lg bg-[var(--green)] px-4 py-2 text-xs font-extrabold text-[#111] hover:brightness-110 transition"
              >
                <Puzzle className="h-3.5 w-3.5" />
                Train Puzzles
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onOpenOpeningMistakes({ opening: "all" })}
                className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] px-3.5 py-2 text-xs font-bold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition"
              >
                Opening Mistakes ({openingPhase?.puzzles ?? 0})
              </button>
              <button
                type="button"
                onClick={() => onNavigate("repertoire")}
                className="inline-flex items-center gap-2 rounded-lg border border-[var(--accent)]/35 bg-[var(--accent-dim)] px-3.5 py-2 text-xs font-bold text-[var(--accent)] hover:bg-[var(--accent)]/25 transition"
              >
                <BookMarked className="h-3.5 w-3.5" />
                {repertoires.length === 0
                  ? "Repertoire Builder"
                  : `Drill Repertoire (${s?.repertoireDue ?? 0})`}
              </button>
            </div>
          </div>

          {/* Daily goal + Streak card */}
          <div className="flex items-center gap-4 rounded-xl border border-[var(--border-subtle)] bg-[#141310] p-4 sm:min-w-[230px] shrink-0">
            <div className="relative flex h-14 w-14 shrink-0 items-center justify-center">
              <svg className="h-14 w-14 -rotate-90" viewBox="0 0 64 64">
                <circle cx="32" cy="32" r="27" fill="none" stroke="#2c2924" strokeWidth="6" />
                <circle
                  cx="32"
                  cy="32"
                  r="27"
                  fill="none"
                  stroke="var(--accent)"
                  strokeWidth="6"
                  strokeLinecap="round"
                  strokeDasharray={`${2 * Math.PI * 27}`}
                  strokeDashoffset={`${2 * Math.PI * 27 * (1 - dailyPct / 100)}`}
                />
              </svg>
              <span className="absolute text-xs font-extrabold text-[var(--text-primary)]">
                {dailyPct}%
              </span>
            </div>
            <div className="flex flex-col gap-0.5">
              <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--orange)]">
                <Flame className="h-3.5 w-3.5" />
                {s?.streakDays ?? 0} day streak
              </div>
              <div className="text-sm font-extrabold tabular-nums text-[var(--text-primary)]">
                {s?.reviewedToday ?? 0} / {prefs.dailyGoal} today
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">Daily target</div>
            </div>
          </div>
        </div>
      </div>

      {/* Today's 10-Min Plan */}
      {s && (
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
              Today&apos;s 10-Min Plan
            </div>
            <span className="text-[11px] text-[var(--text-muted)]">
              Goal: {Math.max(0, prefs.dailyGoal - (s.reviewedToday ?? 0))} reviews remaining today
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
            <button
              type="button"
              onClick={() => onDrillPuzzles({ mode: s.puzzlesDue > 0 ? "review" : "mixed" })}
              className="rounded-lg border border-[var(--border-subtle)] bg-[#141310] p-3 text-left hover:border-[var(--green)]/50 transition flex items-center justify-between gap-2"
            >
              <div className="min-w-0">
                <div className="text-xs font-bold text-[var(--text-primary)]">
                  1. {s.puzzlesDue > 0 ? `Clear ${Math.min(10, s.puzzlesDue)} Due Puzzles` : "10-Puzzle Mixed Batch"}
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--text-muted)] truncate">
                  {s.puzzlesDue > 0 ? `${s.puzzlesDue} due now` : `${(s.puzzlesUnseen ?? 0).toLocaleString()} unseen`}
                </div>
              </div>
              <span className="shrink-0 text-xs font-bold text-[var(--green)]">Start →</span>
            </button>

            <button
              type="button"
              onClick={() =>
                onOpenOpeningMistakes(
                  weakestOpening ? { opening: weakestOpening.name } : { opening: "all" }
                )
              }
              className="rounded-lg border border-[var(--border-subtle)] bg-[#141310] p-3 text-left hover:border-[var(--orange)]/50 transition flex items-center justify-between gap-2"
            >
              <div className="min-w-0">
                <div className="text-xs font-bold text-[var(--text-primary)]">
                  2. {weakestOpening ? `Fix ${weakestOpening.name}` : "Inspect Opening Blunders"}
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--text-muted)] truncate">
                  {openingPhase ? `${openingPhase.puzzles} early-game errors found` : "Moves 1–15 audit"}
                </div>
              </div>
              <span className="shrink-0 text-xs font-bold text-[var(--orange)]">Inspect →</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate("repertoire")}
              className="rounded-lg border border-[var(--border-subtle)] bg-[#141310] p-3 text-left hover:border-[var(--accent)]/50 transition flex items-center justify-between gap-2"
            >
              <div className="min-w-0">
                <div className="text-xs font-bold text-[var(--text-primary)]">
                  3. {repertoires.length > 0 ? `Drill Repertoire (${s.repertoireDue} due)` : "Build Repertoire from Games"}
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--text-muted)] truncate">
                  {repertoires.length > 0 ? "Full lines or sparring" : "1-click import from your games"}
                </div>
              </div>
              <span className="shrink-0 text-xs font-bold text-[var(--accent)]">Open →</span>
            </button>
          </div>
        </div>
      )}

      {/* 4 KPI cards (sober, numeric) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
            Avg Accuracy
          </div>
          <div className="mt-1.5 text-2xl font-extrabold tabular-nums text-[var(--text-primary)]">
            {s?.avgAccuracy !== null && s?.avgAccuracy !== undefined ? `${s.avgAccuracy}%` : `${winRate}% WR`}
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
            {s?.avgAccuracy !== null && s?.avgAccuracy !== undefined
              ? `${s?.analyzedGames ?? 0} analyzed games`
              : "Backfill running or open a report"}
          </div>
        </div>

        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
            Puzzles Mastered
          </div>
          <div className="mt-1.5 text-2xl font-extrabold tabular-nums text-[var(--text-primary)]">
            {s?.puzzlesMastered ?? 0}
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
            {s?.puzzlesDue ?? 0} due · {(s?.totalPuzzles ?? 0).toLocaleString()} extracted
          </div>
        </div>

        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
            Repertoire Mastery
          </div>
          <div className="mt-1.5 text-2xl font-extrabold tabular-nums text-[var(--text-primary)]">
            {s?.repertoireMastered ?? 0}
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
            {repertoires.length > 0
              ? `${s?.repertoireDue ?? 0} moves due`
              : "No active repertoire"}
          </div>
        </div>

        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
            Win / Draw / Loss
          </div>
          <div className="mt-1.5 text-lg font-extrabold tabular-nums text-[var(--text-primary)]">
            <span className="text-[var(--green)]">{s?.wins ?? 0}</span> /{" "}
            <span className="text-[var(--text-secondary)]">{s?.draws ?? 0}</span> /{" "}
            <span className="text-[var(--red)]">{s?.losses ?? 0}</span>
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
            {winRate}% winrate · {(s?.totalGames ?? 0).toLocaleString()} games
          </div>
        </div>
      </div>

      {/* Two-column spotlight: Focus Areas + Recent Games */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
              Priority Focus Areas
            </h2>
            <button
              type="button"
              onClick={() => onNavigate("insights")}
              className="text-xs font-semibold text-[var(--accent)] hover:underline"
            >
              Full Insights →
            </button>
          </div>

          {weakestPhase ? (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[#141310] p-3.5 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-[11px] font-bold uppercase text-[var(--orange)]">
                  Weakest Phase: {weakestPhase.phase}
                </div>
                <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
                  {weakestPhase.puzzles} blunders · avg drop {(weakestPhase.avgDrop / 100).toFixed(2)} pawns
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {weakestPhase.phase === "opening" && (
                  <button
                    type="button"
                    onClick={() => onOpenOpeningMistakes({ opening: "all" })}
                    className="rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs font-semibold hover:bg-[var(--bg-hover)]"
                  >
                    Inspect Errors
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onDrillPuzzles({ phase: weakestPhase.phase, mode: "mixed" })}
                  className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-bold text-[#141310]"
                >
                  Drill Phase
                </button>
              </div>
            </div>
          ) : null}

          {weakestOpening ? (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[#141310] p-3.5 flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="text-[11px] font-bold uppercase text-[var(--red)]">
                  Lowest Winrate Opening · {weakestOpening.eco}
                </div>
                <div className="mt-0.5 truncate text-xs font-semibold text-[var(--text-primary)]">
                  {weakestOpening.name}
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  {Math.round((weakestOpening.wins / Math.max(1, weakestOpening.games)) * 100)}% WR across{" "}
                  {weakestOpening.games} games ({weakestOpening.puzzlesCount} blunders)
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => onBrowseGames({ opening: weakestOpening.name })}
                  className="rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs font-semibold hover:bg-[var(--bg-hover)]"
                >
                  Games
                </button>
                <button
                  type="button"
                  onClick={() => onOpenOpeningMistakes({ opening: weakestOpening.name })}
                  className="rounded-lg border border-[var(--red)]/40 bg-[var(--red-dim)] px-3 py-1.5 text-xs font-bold text-[var(--red)] hover:bg-[var(--red)]/25"
                >
                  Fix Errors
                </button>
              </div>
            </div>
          ) : (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[#141310] p-4 text-xs text-[var(--text-muted)]">
              Sync or analyze games to surface opening-level diagnostics.
            </div>
          )}

          {repertoires.length === 0 && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[#141310] p-3.5 flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-bold text-[var(--text-primary)]">
                  No Opening Repertoires Saved
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  Auto-extract your most-played opening lines directly from your game history or import a PGN.
                </div>
              </div>
              <button
                type="button"
                onClick={() => onNavigate("repertoire")}
                className="shrink-0 rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-dim)] px-3 py-1.5 text-xs font-bold text-[var(--accent)]"
              >
                Open Repertoire
              </button>
            </div>
          )}
        </div>

        {/* Recent Games */}
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
              Recent Games
            </h2>
            <button
              type="button"
              onClick={() => onNavigate("games")}
              className="text-xs font-semibold text-[var(--accent)] hover:underline"
            >
              All Games →
            </button>
          </div>

          {recentGames.length === 0 ? (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[#141310] p-6 text-center text-xs text-[var(--text-muted)]">
              No games imported yet. Go to <b>Games</b> to link Lichess or Chess.com.
            </div>
          ) : (
            <div className="flex flex-col divide-y divide-[var(--border-subtle)] rounded-lg border border-[var(--border-subtle)] bg-[#141310] overflow-hidden">
              {recentGames.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => onOpenGameReview({ gameId: g.id, sidebarTab: "report" })}
                  className="flex items-center justify-between gap-3 px-3 py-2.5 text-left hover:bg-[var(--bg-hover)] transition"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                      {g.white_username} vs {g.black_username}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                      <span
                        className={`font-semibold capitalize ${
                          g.result === "win"
                            ? "text-[var(--green)]"
                            : g.result === "loss"
                              ? "text-[var(--red)]"
                              : "text-[var(--text-secondary)]"
                        }`}
                      >
                        {g.result}
                      </span>
                      {g.opening_eco && (
                        <span className="truncate text-[var(--accent)]">
                          · {g.opening_eco} {g.opening_name}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {typeof g.white_accuracy === "number" && (
                      <span className="rounded bg-[var(--bg-elevated)] px-2 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                        {g.white_accuracy.toFixed(0)}% / {g.black_accuracy?.toFixed(0) ?? "—"}%
                      </span>
                    )}
                    <span className="text-[11px] font-semibold text-[var(--green)]">Review →</span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
