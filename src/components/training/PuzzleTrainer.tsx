"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Chess } from "chess.js";
import type { Key } from "chessground/types";
import type { DrawShape } from "chessground/draw";
import {
  CheckCircle2,
  Filter,
  Flame,
  Lightbulb,
  RotateCcw,
  SkipForward,
} from "lucide-react";
import ChessBoard, { type MoveAnnotationOverlay } from "@/components/board/ChessBoard";
import { getClientAuthHeaders } from "@/lib/supabase";
import { useLiveAnalysis } from "@/hooks/useLiveAnalysis";
import { classifyMove } from "@/lib/analysis";
import { useAuth } from "@/hooks/useAuth";
import { MOTIF_META } from "@/lib/motifs";
import { playChessSound, soundForMove, usePreferences } from "@/lib/preferences";
import type {
  FsrsRatingChoice,
  Puzzle,
  PuzzlePhase,
  PuzzleProgressStats,
  PuzzleTrainingKind,
  PuzzleTrainingMode,
} from "@/types";
import {
  formatDueLabel,
  getPuzzleReason,
  getPuzzleStageMeta,
  TrainingModeSelector,
} from "@/components/training/puzzle/puzzleUi";
import {
  PuzzleHeaderBar,
  PuzzleProgressSection,
  PuzzleRouteList,
} from "@/components/training/puzzle/puzzlePanels";

function formatEvalPt(score: number): string {
  if (Math.abs(score) >= 90_000) {
    const m = 100_000 - Math.abs(score);
    return `${score > 0 ? "+" : "-"}M${m}`;
  }
  return `${score > 0 ? "+" : ""}${(score / 100).toFixed(2)}`;
}

type PuzzleState = "solving" | "wrong" | "correct" | "rating";
const PUZZLE_BATCH_LIMIT = 20;
const TRAINING_MODE_STORAGE_KEY = "chessRecall:puzzleTrainingMode";
const PUZZLE_SESSION_SOLVED_STORAGE_KEY = "chessRecall:puzzleSessionSolvedCount";

type PuzzleReviewTarget = {
  gameId: string;
  reviewIndex?: number;
  sidebarTab?: "engine" | "report";
  viewerColor?: "white" | "black";
};

const FSRS_BUTTONS: Array<{
  key: FsrsRatingChoice;
  label: string;
  shortcut: string;
  bg: string;
  color: string;
  border: string;
  hoverBg: string;
}> = [
  {
    key: "again",
    label: "Again",
    shortcut: "1",
    bg: "rgba(229,83,75,0.14)",
    color: "var(--red)",
    border: "rgba(229,83,75,0.35)",
    hoverBg: "rgba(229,83,75,0.24)",
  },
  {
    key: "hard",
    label: "Hard",
    shortcut: "2",
    bg: "rgba(224,138,60,0.14)",
    color: "var(--orange)",
    border: "rgba(224,138,60,0.35)",
    hoverBg: "rgba(224,138,60,0.24)",
  },
  {
    key: "good",
    label: "Good",
    shortcut: "3",
    bg: "rgba(129,182,76,0.14)",
    color: "var(--green)",
    border: "rgba(129,182,76,0.35)",
    hoverBg: "rgba(129,182,76,0.24)",
  },
  {
    key: "easy",
    label: "Easy",
    shortcut: "4",
    bg: "rgba(69,169,150,0.14)",
    color: "var(--teal)",
    border: "rgba(69,169,150,0.35)",
    hoverBg: "rgba(69,169,150,0.24)",
  },
];

function uciToSquares(uci: string): [Key, Key] {
  return [uci.slice(0, 2) as Key, uci.slice(2, 4) as Key];
}

function applyUciMove(fen: string, uci: string): string | null {
  try {
    const chess = new Chess(fen);
    const result = chess.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.length === 5 ? (uci[4] as "q" | "r" | "b" | "n") : undefined,
    });
    return result ? chess.fen() : null;
  } catch {
    return null;
  }
}

function uciToSanSafe(fen: string, uci: string): string {
  try {
    const chess = new Chess(fen);
    const move = chess.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.length === 5 ? (uci[4] as "q" | "r" | "b" | "n") : undefined,
    });
    return move?.san ?? uci;
  } catch {
    return uci;
  }
}

function phaseLabel(phase: string): string {
  switch (phase) {
    case "opening":
      return "Opening";
    case "middlegame":
      return "Middlegame";
    case "endgame":
      return "Endgame";
    default:
      return phase;
  }
}

function getPuzzleSolutionLineUci(puzzle: Puzzle): string[] {
  const rawSolutionLine = (puzzle as Puzzle & { solution_line_uci?: unknown }).solution_line_uci;
  if (Array.isArray(rawSolutionLine) && rawSolutionLine.length > 0) {
    return rawSolutionLine.map((v) => String(v)).filter(Boolean);
  }
  return puzzle.solution_move ? [puzzle.solution_move] : [];
}

function getPuzzleReviewIndex(puzzle: Puzzle): number {
  return puzzle.player_color === "white"
    ? Math.max(0, puzzle.move_number * 2 - 1)
    : Math.max(0, puzzle.move_number * 2);
}

export interface PuzzleRequestedFilter {
  mode?: PuzzleTrainingMode;
  phase?: PuzzlePhase | "all";
  motif?: string;
  opening?: string;
  color?: "white" | "black" | "all";
  key: number;
}

interface PuzzleTrainerProps {
  onOpenGameReview?: (target: PuzzleReviewTarget) => void;
  requestedFilter?: PuzzleRequestedFilter | null;
  onRequestedFilterHandled?: () => void;
}

export default function PuzzleTrainer({
  onOpenGameReview,
  requestedFilter = null,
  onRequestedFilterHandled,
}: PuzzleTrainerProps) {
  const { userId } = useAuth();
  const [prefs] = usePreferences();

  const [trainingMode, setTrainingMode] = useState<PuzzleTrainingMode>("mixed");
  const [phaseFilter, setPhaseFilter] = useState<PuzzlePhase | "all">("all");
  const [colorFilter, setColorFilter] = useState<"white" | "black" | "all">("all");
  const [kindFilter, setKindFilter] = useState<PuzzleTrainingKind | "all">("all");
  const [motifFilter, setMotifFilter] = useState<string>("all");
  const [openingFilter, setOpeningFilter] = useState<string>("all");
  const [openingsList, setOpeningsList] = useState<Array<{ eco: string; name: string; count: number }>>([]);
  const [showFilters, setShowFilters] = useState(false);

  const [modeReady, setModeReady] = useState(false);
  const [puzzles, setPuzzles] = useState<Puzzle[]>([]);
  const [progressStats, setProgressStats] = useState<PuzzleProgressStats | null>(null);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [state, setState] = useState<PuzzleState>("solving");

  const [playedMoves, setPlayedMoves] = useState<string[]>([]);
  const [viewPly, setViewPly] = useState<number>(0);
  const [wrongFen, setWrongFen] = useState<string | undefined>();
  const [wrongLastMove, setWrongLastMove] = useState<[Key, Key] | undefined>();
  const [promotionPending, setPromotionPending] = useState<{
    orig: Key;
    dest: Key;
    color: "w" | "b";
  } | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hoveredSrs, setHoveredSrs] = useState<number | null>(null);
  const [ratedIds, setRatedIds] = useState<Set<string>>(new Set());
  const [sessionSolvedCount, setSessionSolvedCount] = useState(0);
  const [cleanStreak, setCleanStreak] = useState(0);
  const [bestStreak, setBestStreak] = useState(0);
  const [mistakeCount, setMistakeCount] = useState(0);
  const [wasRevealed, setWasRevealed] = useState(false);
  const [hintLevel, setHintLevel] = useState<0 | 1 | 2>(0);
  const [showPlayedMove, setShowPlayedMove] = useState(false);
  const [isCompactLayout, setIsCompactLayout] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [missedBatchPuzzles, setMissedBatchPuzzles] = useState<Puzzle[]>([]);
  const [blitzActive, setBlitzActive] = useState(false);
  const [blitzSecondsLeft, setBlitzSecondsLeft] = useState(180);
  const [blitzSolved, setBlitzSolved] = useState(0);

  const wrongResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const revealTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const puzzleShownAtRef = useRef<number>(Date.now());

  useEffect(() => {
    if (typeof window === "undefined") return;
    const stored = window.localStorage.getItem(TRAINING_MODE_STORAGE_KEY);
    if (stored === "mixed" || stored === "review" || stored === "new" || stored === "weak") {
      setTrainingMode(stored);
    }
    const storedSolved = window.sessionStorage.getItem(PUZZLE_SESSION_SOLVED_STORAGE_KEY);
    if (storedSolved && Number.isFinite(Number(storedSolved))) {
      setSessionSolvedCount(Math.max(0, Math.floor(Number(storedSolved))));
    }
    setModeReady(true);
  }, []);

  useEffect(() => {
    if (!modeReady || typeof window === "undefined") return;
    window.localStorage.setItem(TRAINING_MODE_STORAGE_KEY, trainingMode);
  }, [trainingMode, modeReady]);

  useEffect(() => {
    if (!modeReady || typeof window === "undefined") return;
    window.sessionStorage.setItem(PUZZLE_SESSION_SOLVED_STORAGE_KEY, String(sessionSolvedCount));
  }, [modeReady, sessionSolvedCount]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const syncLayout = () => setIsCompactLayout(window.innerWidth < 960);
    syncLayout();
    window.addEventListener("resize", syncLayout);
    return () => window.removeEventListener("resize", syncLayout);
  }, []);

  const resetPuzzleUi = useCallback(() => {
    setPlayedMoves([]);
    setViewPly(0);
    setState("solving");
    setWrongFen(undefined);
    setWrongLastMove(undefined);
    setPromotionPending(null);
    setMistakeCount(0);
    setWasRevealed(false);
    setHintLevel(0);
    setShowPlayedMove(false);
    puzzleShownAtRef.current = Date.now();
  }, []);

  const lastHandledFilterKeyRef = useRef<number | null>(null);

  useEffect(() => {
    if (!requestedFilter || lastHandledFilterKeyRef.current === requestedFilter.key) return;
    lastHandledFilterKeyRef.current = requestedFilter.key;
    if (requestedFilter.mode) setTrainingMode(requestedFilter.mode);
    setPhaseFilter(requestedFilter.phase ?? "all");
    setColorFilter(requestedFilter.color ?? "all");
    setMotifFilter(requestedFilter.motif ?? "all");
    setOpeningFilter(requestedFilter.opening ?? "all");
    if (
      (requestedFilter.phase && requestedFilter.phase !== "all") ||
      (requestedFilter.color && requestedFilter.color !== "all") ||
      (requestedFilter.motif && requestedFilter.motif !== "all") ||
      (requestedFilter.opening && requestedFilter.opening !== "all")
    ) {
      setShowFilters(true);
    }
    onRequestedFilterHandled?.();
  }, [requestedFilter, onRequestedFilterHandled]);

  const fetchPuzzles = useCallback(
    async (mode: PuzzleTrainingMode) => {
      if (!userId) {
        setError("Sign in to load puzzles.");
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          limit: String(PUZZLE_BATCH_LIMIT),
          mode,
          phase: phaseFilter,
          color: colorFilter,
          kind: kindFilter,
          motif: motifFilter,
          opening: openingFilter,
        });
        const res = await fetch(`/api/puzzles?${params.toString()}`, {
          headers: await getClientAuthHeaders(),
        });
        if (!res.ok) {
          const payload = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(payload.error ?? "Failed to load puzzles");
        }
        const payload = (await res.json()) as {
          puzzles?: Puzzle[];
          stats?: PuzzleProgressStats;
          openings?: Array<{ eco: string; name: string; count: number }>;
        };
        setPuzzles(payload.puzzles ?? []);
        setProgressStats(payload.stats ?? null);
        if (payload.openings) setOpeningsList(payload.openings);
        setCurrentIndex(0);
        setRatedIds(new Set());
        setMissedBatchPuzzles([]);
        resetPuzzleUi();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [colorFilter, kindFilter, motifFilter, openingFilter, phaseFilter, resetPuzzleUi, userId]
  );

  useEffect(() => {
    if (!modeReady) return;
    void fetchPuzzles(trainingMode);
  }, [fetchPuzzles, modeReady, trainingMode]);

  const currentPuzzle = puzzles[currentIndex] ?? null;

  useEffect(() => {
    if (!currentPuzzle) return;
    resetPuzzleUi();
  }, [currentPuzzle, resetPuzzleUi]);

  const baseFen = currentPuzzle?.fen ?? "start";
  const playedInGameLabel = useMemo(() => {
    if (!currentPuzzle?.blunder_move) return "-";
    return uciToSanSafe(currentPuzzle.fen, currentPuzzle.blunder_move);
  }, [currentPuzzle]);

  const { displayFen, displayLastMove } = useMemo(() => {
    let f = baseFen;
    let lm: [Key, Key] | undefined;
    if (wrongFen) return { displayFen: wrongFen, displayLastMove: wrongLastMove };
    if (currentPuzzle) {
      for (let i = 0; i < viewPly; i++) {
        const uci = playedMoves[i];
        if (!uci) break;
        const newF = applyUciMove(f, uci);
        if (newF) f = newF;
        lm = uciToSquares(uci);
      }
    }
    return { displayFen: f, displayLastMove: lm };
  }, [baseFen, currentPuzzle, viewPly, playedMoves, wrongFen, wrongLastMove]);

  const retryPuzzle = useCallback(() => {
    if (wrongResetTimerRef.current) clearTimeout(wrongResetTimerRef.current);
    if (revealTimerRef.current) clearInterval(revealTimerRef.current);
    resetPuzzleUi();
  }, [resetPuzzleUi]);

  useEffect(() => {
    if (!blitzActive) return;
    if (blitzSecondsLeft <= 0) return;
    if (blitzSecondsLeft === 15) {
      playChessSound("low-time", prefs.soundEnabled);
    }
    const t = window.setInterval(() => {
      setBlitzSecondsLeft((s) => (s <= 1 ? 0 : s - 1));
    }, 1000);
    return () => window.clearInterval(t);
  }, [blitzActive, blitzSecondsLeft, prefs.soundEnabled]);

  const handleSrsRating = useCallback(
    async (choice: FsrsRatingChoice) => {
      if (!currentPuzzle) return;
      const timeSpentMs = Math.max(0, Date.now() - puzzleShownAtRef.current);

      try {
        const res = await fetch("/api/puzzles", {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            ...(await getClientAuthHeaders()),
          },
          body: JSON.stringify({
            puzzleId: currentPuzzle.id,
            choice,
            revealed: wasRevealed,
            mistakes: mistakeCount,
            timeSpentMs,
          }),
        });
        const payload = (await res.json().catch(() => ({}))) as {
          stats?: PuzzleProgressStats;
        };
        if (res.ok) {
          if (payload.stats) setProgressStats(payload.stats);
          if (typeof window !== "undefined") {
            window.dispatchEvent(new Event("chessrecall:progress-updated"));
          }
        }
      } catch {
        // non-fatal
      }

      const isCleanSolve = !wasRevealed && mistakeCount === 0 && choice !== "again";
      if (isCleanSolve) {
        if (blitzActive && blitzSecondsLeft > 0) setBlitzSolved((b) => b + 1);
        setCleanStreak((s) => {
          const next = s + 1;
          setBestStreak((b) => Math.max(b, next));
          return next;
        });
      } else {
        setCleanStreak(0);
        setMissedBatchPuzzles((prev) =>
          prev.some((p) => p.id === currentPuzzle.id) ? prev : [...prev, currentPuzzle]
        );
      }

      setRatedIds((prev) => new Set(prev).add(currentPuzzle.id));
      setSessionSolvedCount((prev) => prev + 1);

      if (currentIndex >= puzzles.length - 1) {
        playChessSound("complete", prefs.soundEnabled);
        setCurrentIndex(puzzles.length);
        return;
      }
      setCurrentIndex((prev) => prev + 1);
    },
    [
      blitzActive,
      blitzSecondsLeft,
      currentIndex,
      currentPuzzle,
      mistakeCount,
      prefs.soundEnabled,
      puzzles.length,
      wasRevealed,
    ]
  );

  const executeMoveUci = useCallback(
    (moveUci: string) => {
      if (!currentPuzzle) return;
      const targetLine = getPuzzleSolutionLineUci(currentPuzzle);

      if (state !== "solving") {
        try {
          const chess = new Chess(displayFen);
          const m = chess.move({
            from: moveUci.slice(0, 2),
            to: moveUci.slice(2, 4),
            promotion: moveUci.length > 4 ? (moveUci[4] as "q" | "r" | "b" | "n") : "q",
          });
          if (m) {
            playChessSound(soundForMove(m, chess.inCheck()), prefs.soundEnabled);
            const actualUci = `${m.from}${m.to}${m.promotion ?? ""}`;
            const branchBase = playedMoves.slice(0, viewPly);
            const newPlayed = [...branchBase, actualUci];
            setPlayedMoves(newPlayed);
            setViewPly(newPlayed.length);
          }
        } catch {}
        return;
      }

      if (viewPly !== playedMoves.length) {
        setViewPly(playedMoves.length);
        return;
      }

      const expectedMove = targetLine[playedMoves.length];
      const isCorrect =
        expectedMove &&
        (expectedMove === moveUci || (moveUci.length === 4 && expectedMove.startsWith(moveUci)));

      if (isCorrect) {
        const canonicalMove = expectedMove;
        const newPlayed = [...playedMoves, canonicalMove];
        setPlayedMoves(newPlayed);
        setViewPly(newPlayed.length);

        const nextBoardFen = applyUciMove(displayFen, canonicalMove);
        if (nextBoardFen) {
          const c = new Chess(nextBoardFen);
          playChessSound(c.inCheck() ? "check" : "correct", prefs.soundEnabled);
        } else {
          playChessSound("correct", prefs.soundEnabled);
        }

        const isFinished = newPlayed.length >= targetLine.length;
        if (isFinished) {
          setState("correct");
          setTimeout(() => setState("rating"), 500);
        } else {
          const nextMoveUci = targetLine[newPlayed.length];
          setTimeout(() => {
            playChessSound("move", prefs.soundEnabled);
            setPlayedMoves((prev) => {
              const p2 = [...prev, nextMoveUci];
              setViewPly(p2.length);
              return p2;
            });
          }, 320);
        }
      } else {
        playChessSound("wrong", prefs.soundEnabled);
        setState("wrong");
        setMistakeCount((prev) => prev + 1);
        const wFen = applyUciMove(displayFen, moveUci);
        if (wFen) {
          setWrongFen(wFen);
          setWrongLastMove(uciToSquares(moveUci));
        }
        if (wrongResetTimerRef.current) clearTimeout(wrongResetTimerRef.current);
        wrongResetTimerRef.current = setTimeout(() => {
          setWrongFen(undefined);
          setWrongLastMove(undefined);
          setState("solving");
        }, 750);
      }
    },
    [currentPuzzle, displayFen, playedMoves, prefs.soundEnabled, state, viewPly]
  );

  const handleMove = useCallback(
    (orig: Key, dest: Key) => {
      if (!currentPuzzle) return;
      try {
        const chess = new Chess(displayFen);
        const piece = chess.get(orig as Parameters<Chess["get"]>[0]);
        if (
          piece?.type === "p" &&
          ((piece.color === "w" && dest[1] === "8") || (piece.color === "b" && dest[1] === "1"))
        ) {
          setPromotionPending({ orig, dest, color: piece.color });
          return;
        }
      } catch {}
      executeMoveUci(`${orig}${dest}`);
    },
    [currentPuzzle, displayFen, executeMoveUci]
  );

  const handleRevealSolution = useCallback(() => {
    if (!currentPuzzle) return;
    const targetLine = getPuzzleSolutionLineUci(currentPuzzle);
    setWasRevealed(true);
    setPlayedMoves(targetLine);
    setViewPly(0);
    setState("correct");

    if (revealTimerRef.current) clearInterval(revealTimerRef.current);
    let current = 0;
    revealTimerRef.current = setInterval(() => {
      current++;
      if (current > targetLine.length) {
        if (revealTimerRef.current) clearInterval(revealTimerRef.current);
        setTimeout(() => setState("rating"), 400);
      } else {
        playChessSound("move", prefs.soundEnabled);
        setViewPly(current);
      }
    }, 520);
  }, [currentPuzzle, prefs.soundEnabled]);

  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (state === "rating" || state === "correct") {
        if (e.key === "ArrowLeft") setViewPly((p) => Math.max(0, p - 1));
        if (e.key === "ArrowRight") setViewPly((p) => Math.min(playedMoves.length, p + 1));
      }
      if (state === "solving" && (e.key === "h" || e.key === "H")) {
        setHintLevel((h) => (h < 2 ? ((h + 1) as 0 | 1 | 2) : 2));
      }
      if (state !== "rating") return;
      if (e.key === "1") void handleSrsRating("again");
      else if (e.key === "2") void handleSrsRating("hard");
      else if (e.key === "3") void handleSrsRating("good");
      else if (e.key === "4") void handleSrsRating("easy");
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [state, playedMoves.length, handleSrsRating]);

  useEffect(() => {
    return () => {
      if (wrongResetTimerRef.current) clearTimeout(wrongResetTimerRef.current);
      if (revealTimerRef.current) clearInterval(revealTimerRef.current);
    };
  }, []);

  const isSolving = state === "solving";
  const isWrong = state === "wrong";
  const isCorrect = state === "correct" || state === "rating";
  const isRating = state === "rating";
  const isAutoRevealing = wasRevealed && state === "correct" && viewPly < playedMoves.length;

  const { lines: engineLines, depth: engineDepth, isSearching: engineSearching } = useLiveAnalysis(
    displayFen,
    isRating || state === "correct"
  );

  const evalCacheRef = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    if (engineLines.length > 0 && engineDepth >= 8) {
      evalCacheRef.current.set(displayFen, engineLines[0].score);
    }
  }, [displayFen, engineLines, engineDepth]);

  const boardAnnotation = useMemo((): MoveAnnotationOverlay | undefined => {
    if (viewPly === 0 || playedMoves.length === 0 || !playedMoves[viewPly - 1]) return undefined;
    const lastUci = playedMoves[viewPly - 1];
    let parentFen = baseFen;
    for (let i = 0; i < viewPly - 1; i++) {
      const next = applyUciMove(parentFen, playedMoves[i]);
      if (next) parentFen = next;
    }
    const prevScore = evalCacheRef.current.get(parentFen);
    const currScore =
      engineLines.length > 0 ? engineLines[0].score : evalCacheRef.current.get(displayFen);
    if (prevScore === undefined || currScore === undefined) return undefined;

    try {
      const turnBefore = new Chess(parentFen).turn();
      const cls = classifyMove(prevScore, currScore, turnBefore, false);
      const SYMBOLS: Record<string, string> = {
        brilliant: "!!",
        great: "!",
        inaccuracy: "?!",
        mistake: "?",
        blunder: "??",
        miss: "?",
      };
      const symbol = SYMBOLS[cls];
      if (!symbol) return undefined;
      const COLOR: Record<string, string> = {
        brilliant: "#1baca6",
        great: "#5c8bb0",
        inaccuracy: "#f6b43d",
        mistake: "#ee6b23",
        blunder: "#fa412d",
        miss: "#ff7769",
      };
      return { square: lastUci.slice(2, 4) as Key, symbol, color: COLOR[cls] ?? "#999" };
    } catch {
      return undefined;
    }
  }, [displayFen, engineLines, viewPly, playedMoves, baseFen]);

  const hintExpectedUci = useMemo(() => {
    if (!currentPuzzle || !isSolving) return null;
    const line = getPuzzleSolutionLineUci(currentPuzzle);
    return line[playedMoves.length] ?? null;
  }, [currentPuzzle, isSolving, playedMoves.length]);

  const highlightSquare: Key | null =
    hintLevel >= 1 && hintExpectedUci ? (hintExpectedUci.slice(0, 2) as Key) : null;

  const boardShapes = useMemo((): DrawShape[] => {
    if (isSolving && hintLevel >= 2 && hintExpectedUci) {
      return [
        {
          orig: hintExpectedUci.slice(0, 2) as Key,
          dest: hintExpectedUci.slice(2, 4) as Key,
          brush: "green",
        },
      ];
    }
    if (isCorrect && engineLines.length > 0 && engineDepth >= 4) {
      return engineLines.slice(0, 2).map((line, i) => ({
        orig: line.move.slice(0, 2) as Key,
        dest: line.move.slice(2, 4) as Key,
        brush: i === 0 ? "paleBlue" : "paleGrey",
      }));
    }
    return [];
  }, [engineDepth, engineLines, hintExpectedUci, hintLevel, isCorrect, isSolving]);

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-sm text-[var(--text-muted)]">
        Loading your FSRS puzzle queue…
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
        <div className="text-sm text-[var(--red)]">{error}</div>
        <button
          type="button"
          onClick={() => void fetchPuzzles(trainingMode)}
          className="rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] px-4 py-2 text-xs font-semibold"
        >
          Retry
        </button>
      </div>
    );
  }

  // Session complete or empty filter state
  if ((blitzActive && blitzSecondsLeft === 0) || currentIndex >= puzzles.length || puzzles.length === 0 || !currentPuzzle) {
    const isBlitzEnded = blitzActive && blitzSecondsLeft === 0;
    const isComplete = puzzles.length > 0 && currentIndex >= puzzles.length;
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-5 p-8 text-center">
        <div className="flex h-16 w-16 items-center justify-center rounded-full border border-[var(--green)]/30 bg-[var(--green-dim)]">
          <CheckCircle2 className="h-8 w-8 text-[var(--green)]" />
        </div>
        <div>
          <h2 className="text-lg font-extrabold text-[var(--text-primary)]">
            {isBlitzEnded ? `3-Min Blitz Over — ${blitzSolved} clean solves` : isComplete ? "Batch Complete!" : "No puzzles match these filters"}
          </h2>
          <p className="mt-1 max-w-md text-xs text-[var(--text-muted)]">
            {isBlitzEnded
              ? `You solved ${blitzSolved} puzzle(s) cleanly within 3 minutes.`
              : isComplete
                ? `You completed ${puzzles.length} puzzles · Best clean streak this session: ${bestStreak}`
                : "Adjust your mode or tactical filters below to load another training batch."}
          </p>
        </div>

        <div className="w-full max-w-md flex flex-col gap-3">
          <TrainingModeSelector mode={trainingMode} onChange={setTrainingMode} compact={isCompactLayout} />
          <div className="flex flex-wrap justify-center gap-2">
            {missedBatchPuzzles.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  const toRetry = [...missedBatchPuzzles];
                  setPuzzles(toRetry);
                  setMissedBatchPuzzles([]);
                  setCurrentIndex(0);
                  setRatedIds(new Set());
                  setBlitzActive(false);
                  resetPuzzleUi();
                }}
                className="rounded-lg border border-[var(--orange)]/45 bg-[var(--orange-dim)] px-4 py-2 text-xs font-bold text-[var(--orange)] hover:bg-[var(--orange)]/25"
              >
                Retry Missed ({missedBatchPuzzles.length})
              </button>
            )}
            {(phaseFilter !== "all" ||
              colorFilter !== "all" ||
              motifFilter !== "all" ||
              kindFilter !== "all" ||
              openingFilter !== "all") && (
              <button
                type="button"
                onClick={() => {
                  setPhaseFilter("all");
                  setColorFilter("all");
                  setMotifFilter("all");
                  setKindFilter("all");
                  setOpeningFilter("all");
                }}
                className="rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-dim)] px-4 py-2 text-xs font-bold text-[var(--accent)]"
              >
                Clear Filters
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                if (isBlitzEnded) setBlitzActive(false);
                void fetchPuzzles(trainingMode);
              }}
              className="rounded-lg bg-[var(--green)] px-5 py-2 text-xs font-extrabold text-[#111]"
            >
              Load Next Batch
            </button>
          </div>
        </div>
      </div>
    );
  }

  const boardInteractive = state === "solving" || state === "rating" || (state === "correct" && !isAutoRevealing);
  const currentStage = getPuzzleStageMeta(currentPuzzle);
  const currentReason = getPuzzleReason(currentPuzzle, currentStage);
  const currentDueLabel = formatDueLabel(currentPuzzle.srs_due_at);
  const currentReviewTarget: PuzzleReviewTarget = {
    gameId: currentPuzzle.game_id,
    reviewIndex: getPuzzleReviewIndex(currentPuzzle),
    sidebarTab: "report",
    viewerColor: currentPuzzle.player_color,
  };
  const solutionLineUci = getPuzzleSolutionLineUci(currentPuzzle);
  const sessionProgressPercent = Math.round((ratedIds.size / Math.max(1, puzzles.length)) * 100);
  const currentAccuracy =
    currentPuzzle.times_seen > 0
      ? Math.round((currentPuzzle.times_correct / currentPuzzle.times_seen) * 100)
      : null;
  const onlyMoveGap =
    currentPuzzle.eval_second_best === null
      ? null
      : Math.round(Math.abs(currentPuzzle.eval_best - currentPuzzle.eval_second_best));

  const focusCards = [
    { label: "Swing", value: `${(currentPuzzle.eval_drop / 100).toFixed(2)}p` },
    {
      label: "Best Move Gap",
      value: onlyMoveGap !== null ? `${(onlyMoveGap / 100).toFixed(2)}p` : "Multi",
    },
    { label: "Clean Rate", value: currentAccuracy !== null ? `${currentAccuracy}%` : "New" },
    { label: "Next Check", value: currentDueLabel ?? "After rating" },
  ];

  const routeSummary =
    progressStats && progressStats.due_now > puzzles.length
      ? `${progressStats.due_now} due in library · ${puzzles.length} loaded`
      : `${puzzles.length} puzzle${puzzles.length === 1 ? "" : "s"} in this batch`;

  return (
    <div className="flex flex-1 min-h-0 flex-col lg:flex-row overflow-hidden">
      {/* Main Board Area */}
      <section className="flex flex-1 flex-col items-center justify-start gap-3 overflow-y-auto px-4 py-4 min-w-0">
        {/* Filter Bar & Streak Pill */}
        <div className="flex w-full max-w-[min(680px,calc(100vh-220px))] flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowFilters((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
                showFilters ||
                phaseFilter !== "all" ||
                colorFilter !== "all" ||
                motifFilter !== "all" ||
                kindFilter !== "all" ||
                openingFilter !== "all"
                  ? "border-[var(--accent)]/45 bg-[var(--accent-dim)] text-[var(--accent)]"
                  : "border-[var(--border)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
              }`}
            >
              <Filter className="h-3.5 w-3.5" /> Filters
            </button>
            <button
              type="button"
              onClick={() => {
                if (blitzActive) {
                  setBlitzActive(false);
                } else {
                  setBlitzSecondsLeft(180);
                  setBlitzSolved(0);
                  setBlitzActive(true);
                }
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 font-mono text-xs font-bold transition ${
                blitzActive
                  ? "border-[var(--orange)]/50 bg-[var(--orange-dim)] text-[var(--orange)]"
                  : "border-[var(--border)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
              }`}
              title="Toggle 3-minute timed drill"
            >
              {blitzActive
                ? `${Math.floor(blitzSecondsLeft / 60)}:${String(blitzSecondsLeft % 60).padStart(2, "0")} · ${blitzSolved}`
                : "3m Blitz"}
            </button>
            {cleanStreak > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full border border-[var(--orange)]/35 bg-[var(--orange-dim)] px-2.5 py-0.5 text-[11px] font-bold text-[var(--orange)]">
                <Flame className="h-3.5 w-3.5" /> {cleanStreak} streak
              </span>
            )}
            {currentPuzzle.opening_eco && (
              <span className="hidden sm:inline-flex items-center rounded-full border border-[var(--border)] bg-[var(--bg-surface)] px-2.5 py-0.5 text-[11px] text-[var(--text-secondary)] max-w-[260px] truncate">
                {currentPuzzle.opening_eco} · {currentPuzzle.opening_name}
              </span>
            )}
          </div>

          <div className="flex flex-wrap gap-1">
            {(currentPuzzle.motifs ?? []).slice(0, 3).map((m) => {
              const meta = MOTIF_META[m] ?? { label: m, color: "var(--accent)" };
              return (
                <span
                  key={m}
                  style={{ color: meta.color, borderColor: `${meta.color}44` }}
                  className="rounded-full border bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-bold"
                >
                  {meta.label}
                </span>
              );
            })}
          </div>
        </div>

        {/* Collapsible Filter Controls */}
        {showFilters && (
          <div className="grid w-full max-w-[min(680px,calc(100vh-220px))] grid-cols-2 sm:grid-cols-3 gap-2 rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] p-3 text-xs">
            <div>
              <label className="text-[10px] uppercase text-[var(--text-muted)] font-bold">Phase</label>
              <select
                value={phaseFilter}
                onChange={(e) => setPhaseFilter(e.target.value as PuzzlePhase | "all")}
                className="mt-1 w-full rounded-md border border-[var(--border)] bg-[#141310] px-2 py-1.5 text-xs"
              >
                <option value="all">All Phases</option>
                <option value="opening">Opening</option>
                <option value="middlegame">Middlegame</option>
                <option value="endgame">Endgame</option>
              </select>
            </div>
            <div>
              <label className="text-[10px] uppercase text-[var(--text-muted)] font-bold">Color</label>
              <select
                value={colorFilter}
                onChange={(e) => setColorFilter(e.target.value as "white" | "black" | "all")}
                className="mt-1 w-full rounded-md border border-[var(--border)] bg-[#141310] px-2 py-1.5 text-xs"
              >
                <option value="all">Both Sides</option>
                <option value="white">White</option>
                <option value="black">Black</option>
              </select>
            </div>
            <div>
              <label className="text-[10px] uppercase text-[var(--text-muted)] font-bold">Type</label>
              <select
                value={kindFilter}
                onChange={(e) => setKindFilter(e.target.value as PuzzleTrainingKind | "all")}
                className="mt-1 w-full rounded-md border border-[var(--border)] bg-[#141310] px-2 py-1.5 text-xs"
              >
                <option value="all">Strict + Practice</option>
                <option value="strict">Strict Only</option>
                <option value="practice">Practice Only</option>
              </select>
            </div>
            <div>
              <label className="text-[10px] uppercase text-[var(--text-muted)] font-bold">Motif</label>
              <select
                value={motifFilter}
                onChange={(e) => setMotifFilter(e.target.value)}
                className="mt-1 w-full rounded-md border border-[var(--border)] bg-[#141310] px-2 py-1.5 text-xs"
              >
                <option value="all">All Motifs</option>
                {Object.entries(MOTIF_META).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="col-span-2">
              <label className="text-[10px] uppercase text-[var(--text-muted)] font-bold">Opening</label>
              <select
                value={openingFilter}
                onChange={(e) => setOpeningFilter(e.target.value)}
                className="mt-1 w-full rounded-md border border-[var(--border)] bg-[#141310] px-2 py-1.5 text-xs"
              >
                <option value="all">All Openings</option>
                {openingsList.map((o) => (
                  <option key={o.name} value={o.name}>
                    {o.eco ? `${o.eco} · ` : ""}{o.name} ({o.count})
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        <PuzzleHeaderBar
          puzzle={currentPuzzle}
          phaseText={phaseLabel(currentPuzzle.phase)}
          currentIndex={currentIndex}
          totalCount={puzzles.length}
          sessionProgressPercent={sessionProgressPercent}
          isCompactLayout={isCompactLayout}
          isSolving={isSolving}
          isWrong={isWrong}
          isCorrect={isCorrect}
          showPlayedMove={showPlayedMove}
          playedInGameLabel={playedInGameLabel}
          onTogglePlayedMove={() => setShowPlayedMove((prev) => !prev)}
          onOpenAssociatedReview={
            currentPuzzle.game_id && onOpenGameReview
              ? () => onOpenGameReview(currentReviewTarget)
              : undefined
          }
        />

        {/* Board + Promotion Modal */}
        <div className="relative w-full max-w-[min(680px,calc(100vh-240px))] rounded-lg shadow-[var(--shadow-board)]">
          {promotionPending && (
            <div className="absolute inset-0 z-20 flex items-center justify-center rounded-lg bg-black/60 backdrop-blur-xs">
              <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] p-4 flex flex-col items-center gap-3">
                <span className="text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                  Promote to
                </span>
                <div className="flex gap-2">
                  {(["q", "r", "b", "n"] as const).map((p) => {
                    const wSym = { q: "♕", r: "♖", b: "♗", n: "♘" };
                    const bSym = { q: "♛", r: "♜", b: "♝", n: "♞" };
                    return (
                      <button
                        key={p}
                        type="button"
                        onClick={() => {
                          const pending = promotionPending;
                          setPromotionPending(null);
                          executeMoveUci(`${pending.orig}${pending.dest}${p}`);
                        }}
                        className="flex h-14 w-14 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] text-3xl hover:border-[var(--green)]"
                      >
                        {promotionPending.color === "w" ? wSym[p] : bSym[p]}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
          <ChessBoard
            fen={displayFen}
            orientation={currentPuzzle.player_color}
            interactive={boardInteractive}
            onMove={handleMove}
            lastMove={displayLastMove}
            showCoordinates={prefs.showCoordinates}
            theme={prefs.boardTheme}
            highlightSquare={highlightSquare}
            shapes={boardShapes}
            annotation={boardAnnotation}
          />
        </div>

        {/* Solution line banner */}
        {isCorrect && (
          <div className="flex w-full max-w-[min(680px,calc(100vh-240px))] items-start gap-2.5 rounded-xl border border-[var(--green)]/30 bg-[var(--green-dim)] px-3.5 py-2.5 text-xs">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--green)]" />
            <div className="flex-1">
              <div className="font-bold text-[var(--green)]">
                Best move: {currentPuzzle.solution_san}
              </div>
              {solutionLineUci.length > 0 && (
                <div className="mt-1.5 flex flex-wrap items-center gap-1">
                  {currentPuzzle.solution_line_san.map((san, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => setViewPly(i + 1)}
                      className={`rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold border ${
                        i < viewPly
                          ? "border-[var(--green)]/40 bg-[var(--green)]/15 text-[var(--green)]"
                          : "border-[var(--border)] bg-[var(--bg-elevated)] text-[var(--text-muted)]"
                      }`}
                    >
                      {san}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* FSRS 4-Button Rating */}
        {isRating && (
          <div className="w-full max-w-[min(680px,calc(100vh-240px))] rounded-xl border border-[var(--green)]/30 bg-[var(--bg-surface)] p-3.5 flex flex-col gap-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold uppercase tracking-wider text-[var(--accent)]">
                Rate Recall (FSRS)
              </span>
              <button
                type="button"
                onClick={retryPuzzle}
                className="inline-flex items-center gap-1 rounded border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <RotateCcw className="h-3 w-3" /> Retry
              </button>
            </div>
            <div className="grid grid-cols-4 gap-2">
              {FSRS_BUTTONS.map((btn, i) => (
                <button
                  key={btn.key}
                  type="button"
                  onMouseEnter={() => setHoveredSrs(i)}
                  onMouseLeave={() => setHoveredSrs(null)}
                  onClick={() => void handleSrsRating(btn.key)}
                  style={{
                    background: hoveredSrs === i ? btn.hoverBg : btn.bg,
                    borderColor: btn.border,
                    color: btn.color,
                  }}
                  className="flex flex-col items-center justify-center rounded-lg border py-2.5 px-2 transition"
                >
                  <span className="text-xs font-extrabold">{btn.label}</span>
                  <span className="text-[10px] opacity-80">
                    {currentPuzzle.fsrs_previews?.[btn.key] ?? ""} [{btn.shortcut}]
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Solving controls */}
        {(isSolving || isWrong) && (
          <div className="flex w-full max-w-[min(680px,calc(100vh-240px))] gap-2">
            <button
              type="button"
              onClick={() => setHintLevel((h) => (h < 2 ? ((h + 1) as 0 | 1 | 2) : 2))}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              title="Keyboard shortcut: H"
            >
              <Lightbulb className="h-3.5 w-3.5 text-[var(--accent)]" />
              {hintLevel === 0 ? "Hint (Piece)" : hintLevel === 1 ? "Hint (Arrow)" : "Shown"}
            </button>
            <button
              type="button"
              onClick={handleRevealSolution}
              className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] px-4 py-2.5 text-xs font-bold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              Reveal Solution
            </button>
            <button
              type="button"
              onClick={() => setCurrentIndex((prev) => prev + 1)}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] px-3.5 py-2.5 text-xs font-semibold text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              <SkipForward className="h-3.5 w-3.5" /> Skip
            </button>
          </div>
        )}
      </section>

      {/* Right Sidebar */}
      <aside className="w-full lg:w-[370px] shrink-0 flex flex-col border-t lg:border-t-0 lg:border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
        <PuzzleProgressSection
          progressStats={progressStats}
          trainingMode={trainingMode}
          onTrainingModeChange={setTrainingMode}
          sessionSolvedCount={sessionSolvedCount}
          sessionProgressPercent={sessionProgressPercent}
          routeSummary={routeSummary}
          currentStage={currentStage}
          phaseTitle={`${phaseLabel(currentPuzzle.phase)} ${currentPuzzle.player_color === "white" ? "attack" : "defense"}`}
          currentReason={currentReason}
          focusCards={focusCards}
          compactModeSelector
        />

        {!isCompactLayout && isRating && (
          <div className="border-b border-[var(--border-subtle)] p-3.5 flex flex-col gap-2">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-bold uppercase tracking-wider text-[var(--text-muted)]">
                SF18 Analysis
              </span>
              <span className="font-mono text-[var(--green)]">
                {engineDepth > 0 ? `d${engineDepth}` : engineSearching ? "…" : "—"}
              </span>
            </div>
            {engineLines.slice(0, 3).map((line, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => {
                  const next = [...playedMoves, ...(line.pvUci.length > 0 ? line.pvUci : [line.move])];
                  setPlayedMoves(next);
                  setViewPly(next.length);
                }}
                className="flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[#141310] px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)]"
              >
                <span className="w-12 rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-center font-mono text-[11px] font-bold">
                  {formatEvalPt(line.score)}
                </span>
                <span className="font-bold text-xs text-[var(--text-primary)]">{line.san}</span>
                <span className="truncate text-[11px] text-[var(--text-muted)]">
                  {line.pv.split(" ").slice(1).join(" ")}
                </span>
              </button>
            ))}
          </div>
        )}

        <PuzzleRouteList
          puzzles={puzzles}
          currentIndex={currentIndex}
          ratedIds={ratedIds}
          phaseLabel={phaseLabel}
          onSelectIndex={setCurrentIndex}
        />

        <div className="border-t border-[var(--border-subtle)] px-3 py-2 flex justify-end">
          <button
            type="button"
            disabled={resetting}
            onClick={async () => {
              if (!confirm("Reset ALL FSRS puzzle schedules back to unseen? This cannot be undone.")) return;
              setResetting(true);
              try {
                await fetch("/api/puzzles", {
                  method: "DELETE",
                  headers: await getClientAuthHeaders(),
                });
                await fetchPuzzles(trainingMode);
              } finally {
                setResetting(false);
              }
            }}
            className="text-[11px] text-[var(--text-muted)] hover:text-[var(--red)]"
          >
            {resetting ? "Resetting…" : "Reset FSRS progress"}
          </button>
        </div>
      </aside>
    </div>
  );
}
