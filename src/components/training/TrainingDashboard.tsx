"use client";

import { useState, useCallback, useEffect } from "react";
import {
  BarChart3,
  BookMarked,
  Gamepad2,
  Home,
  Puzzle as PuzzleIcon,
  Settings2,
  Volume2,
  VolumeX,
} from "lucide-react";
import GamesPanel from "@/components/training/GamesPanel";
import PuzzleTrainer from "@/components/training/PuzzleTrainer";
import RepertoireStudio from "@/components/repertoire/RepertoireStudio";
import OverviewDashboard, { type AppNavTab } from "@/components/overview/OverviewDashboard";
import InsightsDashboard from "@/components/insights/InsightsDashboard";
import AuthModal, { type AuthModalMode } from "@/components/auth/AuthModal";
import { useAuth } from "@/hooks/useAuth";
import { createBrowserClient } from "@/lib/supabase";
import { BOARD_THEMES, playChessSound, usePreferences, type BoardThemeKey } from "@/lib/preferences";
import {
  readLinkedAccounts,
  saveLinkedAccounts,
  restoreLinkedAccountsFromSupabase,
} from "@/lib/linkedAccounts";

import type { GameResult, PuzzlePhase, PuzzleTrainingMode } from "@/types";

type RequestedReviewTarget = {
  gameId: string;
  reviewIndex?: number;
  sidebarTab?: "engine" | "report";
  viewerColor?: "white" | "black";
};

export interface RequestedPuzzleFilter {
  mode?: PuzzleTrainingMode;
  phase?: PuzzlePhase | "all";
  motif?: string;
  opening?: string;
  color?: "white" | "black" | "all";
  key: number;
}

export interface RequestedGamesFilter {
  opening?: string;
  result?: GameResult | "all";
  color?: "white" | "black" | "all";
  key: number;
}

export interface RequestedRepertoireTarget {
  subView?: "library" | "mistakes" | "leaks";
  opening?: string;
  color?: "white" | "black" | "all";
  key: number;
}

function KnightIcon() {
  return (
    <svg width="24" height="24" viewBox="0 0 45 45" fill="none" aria-hidden="true">
      <path
        d="M 22,10 C 32.5,11 38.5,18 38,39 L 15,39 C 15,30 25,32.5 23,18"
        fill="var(--accent)"
        stroke="var(--accent)"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M 24,18 C 24.38,20.91 18.45,25.37 16,27 C 13,29 13.18,31.34 11,31 C 9.958,30.06 12.41,27.96 11,28 C 10,28 11.19,29.23 10,30 C 9,30 5.997,31 6,26 C 6,24 12,14 12,14 C 12,14 13.89,12.1 14,10.5 C 13.27,9.506 13.5,8.5 13.5,7.5 C 14.5,6.5 16.5,10 16.5,10 L 18.5,10 C 18.5,10 19.28,8.008 21,7 C 22,7 22,10 22,10"
        fill="var(--accent)"
        stroke="var(--accent)"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="9" cy="25.5" r="0.6" fill="#141310" />
    </svg>
  );
}

const NAV_ITEMS: Array<{ id: AppNavTab; label: string; Icon: typeof Home }> = [
  { id: "overview", label: "Overview", Icon: Home },
  { id: "puzzles", label: "Puzzles", Icon: PuzzleIcon },
  { id: "repertoire", label: "Repertoire", Icon: BookMarked },
  { id: "games", label: "Games", Icon: Gamepad2 },
  { id: "insights", label: "Insights", Icon: BarChart3 },
];

export default function TrainingDashboard() {
  const { userId, userEmail, loading: authLoading } = useAuth();
  const [prefs, updatePrefs] = usePreferences();
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<AuthModalMode>("signin");
  const [activeNav, setActiveNav] = useState<AppNavTab>("overview");
  const [showPrefs, setShowPrefs] = useState(false);
  const [chessComAvatar, setChessComAvatar] = useState<string | null>(null);
  const [requestedReviewTarget, setRequestedReviewTarget] =
    useState<RequestedReviewTarget | null>(null);
  const [requestedPuzzleFilter, setRequestedPuzzleFilter] =
    useState<RequestedPuzzleFilter | null>(null);
  const [requestedGamesFilter, setRequestedGamesFilter] =
    useState<RequestedGamesFilter | null>(null);
  const [requestedRepertoireTarget, setRequestedRepertoireTarget] =
    useState<RequestedRepertoireTarget | null>(null);

  useEffect(() => {
    const accounts = readLinkedAccounts();
    if (!accounts.chessCom) return;
    fetch(`https://api.chess.com/pub/player/${encodeURIComponent(accounts.chessCom)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { avatar?: string } | null) => {
        if (data?.avatar) setChessComAvatar(data.avatar);
      })
      .catch(() => undefined);
  }, [userId]);

  const handleAuthSuccess = useCallback(async (newUserId: string) => {
    setShowAuthModal(false);
    const local = readLinkedAccounts();
    if (!local.lichess && !local.chessCom) {
      const restored = await restoreLinkedAccountsFromSupabase();
      if (restored) saveLinkedAccounts(restored);
    }
    void newUserId;
  }, []);

  const handleSignOut = useCallback(async () => {
    const supabase = createBrowserClient();
    await supabase.auth.signOut();
  }, []);

  useEffect(() => {
    const supabase = createBrowserClient();
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event) => {
      if (event === "PASSWORD_RECOVERY") {
        setAuthModalMode("reset");
        setShowAuthModal(true);
      }
    });
    return () => subscription.unsubscribe();
  }, []);

  const handleOpenGameReview = useCallback((target: RequestedReviewTarget) => {
    setRequestedReviewTarget(target);
    setActiveNav("games");
  }, []);

  const handleDrillPuzzles = useCallback(
    (filter: Omit<RequestedPuzzleFilter, "key">) => {
      setRequestedPuzzleFilter({ ...filter, key: Date.now() });
      setActiveNav("puzzles");
    },
    []
  );

  const handleBrowseGames = useCallback(
    (filter: Omit<RequestedGamesFilter, "key">) => {
      setRequestedGamesFilter({ ...filter, key: Date.now() });
      setActiveNav("games");
    },
    []
  );

  const handleOpenOpeningMistakes = useCallback(
    (filter?: Omit<RequestedRepertoireTarget, "key">) => {
      setRequestedRepertoireTarget({
        subView: "mistakes",
        opening: filter?.opening,
        color: filter?.color,
        key: Date.now(),
      });
      setActiveNav("repertoire");
    },
    []
  );

  const shortHandle = userEmail ? userEmail.split("@")[0] : "Account";

  return (
    <div className="flex min-h-dvh w-full overflow-x-hidden flex-col bg-[var(--bg-base)] text-[var(--text-primary)]">
      {showAuthModal && (
        <AuthModal
          initialMode={authModalMode}
          onAuthSuccess={handleAuthSuccess}
          onDismiss={() => setShowAuthModal(false)}
        />
      )}

      {/* Sticky Header */}
      <header className="sticky top-0 z-40 flex h-14 w-full shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 px-4 lg:px-6 backdrop-blur-md">
        <button
          type="button"
          onClick={() => setActiveNav("overview")}
          className="flex items-center gap-2 shrink-0 text-left"
        >
          <KnightIcon />
          <span className="text-base font-extrabold tracking-tight text-[var(--accent)] whitespace-nowrap">
            Chess Recall
          </span>
        </button>

        {userId && (
          <nav className="hidden md:flex items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[#141310] p-1">
            {NAV_ITEMS.map(({ id, label, Icon }) => {
              const active = activeNav === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveNav(id)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold whitespace-nowrap transition ${
                    active
                      ? "bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-sm"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Icon className={`h-3.5 w-3.5 ${active ? "text-[var(--accent)]" : ""}`} />
                  {label}
                </button>
              );
            })}
          </nav>
        )}

        <div className="relative flex items-center gap-2 shrink-0">
          {userId && (
            <>
              <button
                type="button"
                onClick={() => updatePrefs({ soundEnabled: !prefs.soundEnabled })}
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                title={prefs.soundEnabled ? "Mute sounds" : "Enable sounds"}
              >
                {prefs.soundEnabled ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
              </button>

              <button
                type="button"
                onClick={() => setShowPrefs((v) => !v)}
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                title="Board theme & preferences"
              >
                <Settings2 className="h-4 w-4" />
              </button>
            </>
          )}

          {userId && showPrefs && (
            <div className="absolute right-0 top-11 z-50 w-80 max-w-[calc(100vw-1.5rem)] rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] p-3.5 shadow-[var(--shadow-lg)] flex flex-col gap-3">
              <div className="text-xs font-bold text-[var(--text-primary)]">Board &amp; Training Preferences</div>
              <div>
                <div className="text-[10px] font-bold uppercase text-[var(--text-muted)]">Board Theme</div>
                <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                  {(Object.keys(BOARD_THEMES) as BoardThemeKey[]).map((key) => {
                    const t = BOARD_THEMES[key];
                    const active = prefs.boardTheme === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => updatePrefs({ boardTheme: key })}
                        className={`flex items-center gap-2 rounded-lg border p-1.5 text-[11px] font-semibold ${
                          active
                            ? "border-[var(--accent)] bg-[var(--accent-dim)] text-[var(--accent)]"
                            : "border-[var(--border-subtle)] text-[var(--text-secondary)]"
                        }`}
                      >
                        <span
                          className="h-4 w-4 rounded-sm border border-black/30 shrink-0"
                          style={{ background: `linear-gradient(135deg, ${t.light} 50%, ${t.dark} 50%)` }}
                        />
                        <span className="truncate">{t.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
                  <span>Sound Volume</span>
                  <span className="font-mono text-[11px] text-[var(--text-primary)]">
                    {prefs.soundEnabled ? `${prefs.soundVolume}%` : "Muted"}
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={prefs.soundVolume}
                  onChange={(e) => {
                    const nextVol = Number(e.target.value);
                    updatePrefs({ soundVolume: nextVol, soundEnabled: nextVol > 0 });
                  }}
                  aria-label="Sound volume"
                  className="w-full accent-[var(--accent)]"
                />
                <div className="flex items-center gap-1">
                  {(["move", "capture", "check"] as const).map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => playChessSound(s, true, Math.max(20, prefs.soundVolume))}
                      className="flex-1 rounded border border-[var(--border)] bg-[#141310] py-1 text-[10px] font-semibold capitalize text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>

              <label className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
                <span>Show Coordinates</span>
                <input
                  type="checkbox"
                  checked={prefs.showCoordinates}
                  onChange={(e) => updatePrefs({ showCoordinates: e.target.checked })}
                  className="accent-[var(--accent)]"
                />
              </label>

              <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
                <span>Daily Goal</span>
                <input
                  type="number"
                  min={5}
                  max={200}
                  value={prefs.dailyGoal}
                  onChange={(e) =>
                    updatePrefs({ dailyGoal: Math.max(5, Math.min(200, Number(e.target.value) || 20)) })
                  }
                  className="w-16 rounded border border-[var(--border)] bg-[#141310] px-2 py-0.5 text-right text-xs"
                />
              </div>
            </div>
          )}

          {!authLoading && userId && (
            <div className="flex items-center gap-2">
              {chessComAvatar && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={chessComAvatar}
                  alt="avatar"
                  width={26}
                  height={26}
                  className="rounded-full border border-[var(--border)] object-cover shrink-0"
                />
              )}
              <span
                title={userEmail ?? undefined}
                className="hidden xl:inline max-w-[100px] truncate text-xs font-medium text-[var(--text-secondary)]"
              >
                {shortHandle}
              </span>
              <button
                type="button"
                onClick={handleSignOut}
                className="rounded-lg border border-[var(--border)] px-2.5 py-1 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] whitespace-nowrap"
              >
                Sign Out
              </button>
            </div>
          )}
        </div>
      </header>

      {!authLoading && !userId && (
        <main className="flex flex-1 flex-col items-center justify-center gap-5 px-6 py-16 text-center">
          <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-[var(--accent)]/30 bg-[var(--accent-dim)]">
            <KnightIcon />
          </div>
          <div className="max-w-lg">
            <h1 className="text-3xl font-extrabold tracking-tight text-[var(--text-primary)]">
              Chess Recall
            </h1>
            <p className="mt-2 text-sm text-[var(--text-secondary)]">
              Drill your opening repertoire with spaced repetition, convert real Chess.com &amp; Lichess blunders into targeted puzzles, and review games with Stockfish.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setAuthModalMode("signin");
              setShowAuthModal(true);
            }}
            className="rounded-xl bg-[var(--green)] px-6 py-3 text-sm font-extrabold text-[#111] shadow-md hover:brightness-110"
          >
            Sign In to Start Training
          </button>
        </main>
      )}

      {!authLoading && userId && (
        <main className="flex flex-1 min-h-0 flex-col pb-[calc(3.75rem+env(safe-area-inset-bottom))] md:pb-0">
          {activeNav === "overview" && (
            <OverviewDashboard
              onNavigate={setActiveNav}
              onOpenGameReview={handleOpenGameReview}
              onDrillPuzzles={handleDrillPuzzles}
              onBrowseGames={handleBrowseGames}
              onOpenOpeningMistakes={handleOpenOpeningMistakes}
            />
          )}
          {activeNav === "puzzles" && (
            <PuzzleTrainer
              onOpenGameReview={handleOpenGameReview}
              requestedFilter={requestedPuzzleFilter}
              onRequestedFilterHandled={() => setRequestedPuzzleFilter(null)}
            />
          )}
          {activeNav === "repertoire" && (
            <RepertoireStudio
              onOpenGameReview={handleOpenGameReview}
              onDrillPuzzles={handleDrillPuzzles}
              requestedTarget={requestedRepertoireTarget}
              onRequestedTargetHandled={() => setRequestedRepertoireTarget(null)}
            />
          )}
          {activeNav === "games" && (
            <GamesPanel
              requestedReviewTarget={requestedReviewTarget}
              onRequestedReviewHandled={() => setRequestedReviewTarget(null)}
              requestedFilter={requestedGamesFilter}
              onRequestedFilterHandled={() => setRequestedGamesFilter(null)}
            />
          )}
          {activeNav === "insights" && (
            <InsightsDashboard
              onDrillPuzzles={handleDrillPuzzles}
              onBrowseGames={handleBrowseGames}
              onOpenOpeningMistakes={handleOpenOpeningMistakes}
            />
          )}
        </main>
      )}

      {userId && (
        <nav className="fixed bottom-0 inset-x-0 z-40 grid grid-cols-5 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md md:hidden">
          {NAV_ITEMS.map(({ id, label, Icon }) => {
            const active = activeNav === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveNav(id)}
                className={`flex flex-col items-center justify-center gap-0.5 py-2 text-[10px] font-semibold ${
                  active ? "text-[var(--accent)]" : "text-[var(--text-muted)]"
                }`}
              >
                <Icon className="h-4 w-4" />
                {label}
              </button>
            );
          })}
        </nav>
      )}
    </div>
  );
}
