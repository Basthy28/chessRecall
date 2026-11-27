"use client";

import { useEffect, useRef, useState } from "react";
import { Chess } from "chess.js";
import type { MoveClassification } from "@/lib/analysis";
import { getClientAuthHeaders } from "@/lib/supabase";
import { detectOpeningFromPositions } from "@/lib/ecoBook";
import {
  classifyReviewedMove,
  getMoveAccuracyFromScores,
  type PositionEvaluationSnapshot,
} from "@/lib/reviewReporter";
import { computePhaseAccuracy, hydrateSnapshotsFromAnnotations } from "@/lib/reviewHydration";
import type { GameAnalysisSummary, GameClassificationCounts, StoredMoveAnnotation } from "@/types";

const PRIMARY_ENGINE_URL = "https://r2.chessrecall.qzz.io/stockfish/stockfish-18-single.js";
const PRIMARY_WASM_URL = "https://r2.chessrecall.qzz.io/stockfish/stockfish-18-single.wasm";
const FALLBACK_ENGINE_URL = "/stockfish/stockfish-18-lite-single.js";
const FALLBACK_WASM_URL = "/stockfish/stockfish-18-lite-single.wasm";
const BG_DEPTH = Math.max(10, Number(process.env.NEXT_PUBLIC_ANALYSIS_DEPTH ?? 14));
const BG_MULTI_PV = 2;
const BG_TIMEOUT_MS = 14_000;

export interface MoveAnalysis {
  ply: number;
  san: string;
  turn: "w" | "b";
  classification: MoveClassification;
  accuracy: number;
}

export interface PhaseAccuracySummary {
  opening: { white: number | null; black: number | null };
  middlegame: { white: number | null; black: number | null };
  endgame: { white: number | null; black: number | null };
}

export interface GameStats {
  whiteAccuracy: number;
  blackAccuracy: number;
  breakdown: Array<{
    classification: MoveClassification;
    white: number;
    black: number;
  }>;
  phaseAccuracy?: PhaseAccuracySummary;
  estimatedWhiteElo: number | null;
  estimatedBlackElo: number | null;
}

export interface GameAnalysisResult {
  isAnalyzing: boolean;
  progress: number;
  moves: MoveAnalysis[];
  stats: GameStats | null;
  positionEvals: (number | null)[];
  snapshots: PositionEvaluationSnapshot[];
}

type CachedGameAnalysis = {
  moves: MoveAnalysis[];
  stats: GameStats | null;
  snapshots: PositionEvaluationSnapshot[];
};

const gameAnalysisCache = new Map<string, CachedGameAnalysis>();
type SharedBackgroundWorker = { worker: Worker; blobUrl: string };
let sharedBackgroundWorker: SharedBackgroundWorker | null = null;
let sharedBackgroundWorkerPromise: Promise<SharedBackgroundWorker> | null = null;

async function fetchBgSource(engineUrl: string, wasmUrl: string): Promise<{ worker: Worker; blobUrl: string }> {
  const response = await fetch(engineUrl, {
    method: "GET",
    mode: "cors",
    credentials: "omit",
    cache: "default",
  });
  if (!response.ok) throw new Error(`Background engine fetch failed (${response.status})`);
  const source = await response.text();
  const absWasm = wasmUrl.startsWith("http") ? wasmUrl : `${window.location.origin}${wasmUrl}`;
  const rewrittenSource = source.replace(
    'a=decodeURIComponent(e[0]||location.origin+location.pathname.replace(/\\.js$/i,".wasm"))',
    `a=${JSON.stringify(absWasm)}`
  );
  const blob = new Blob([rewrittenSource], { type: "application/javascript; charset=utf-8" });
  const blobUrl = URL.createObjectURL(blob);
  const worker = new Worker(blobUrl);
  return { worker, blobUrl };
}

async function createBackgroundWorker(): Promise<{ worker: Worker; blobUrl: string }> {
  try {
    return await fetchBgSource(PRIMARY_ENGINE_URL, PRIMARY_WASM_URL);
  } catch {
    return await fetchBgSource(FALLBACK_ENGINE_URL, FALLBACK_WASM_URL);
  }
}

function resetSharedBackgroundWorker() {
  if (sharedBackgroundWorker) {
    try {
      sharedBackgroundWorker.worker.terminate();
    } catch {}
    try {
      URL.revokeObjectURL(sharedBackgroundWorker.blobUrl);
    } catch {}
  }
  sharedBackgroundWorker = null;
  sharedBackgroundWorkerPromise = null;
}

async function ensureSharedBackgroundWorker(): Promise<SharedBackgroundWorker> {
  if (sharedBackgroundWorker) return sharedBackgroundWorker;
  if (sharedBackgroundWorkerPromise) return sharedBackgroundWorkerPromise;

  sharedBackgroundWorkerPromise = (async () => {
    const created = await createBackgroundWorker();
    const { worker } = created;

    await new Promise<void>((resolve, reject) => {
      worker.onmessage = (e: MessageEvent<string>) => {
        const line = typeof e.data === "string" ? e.data : "";
        if (line === "uciok") {
          worker.postMessage("setoption name Threads value 1");
          worker.postMessage("setoption name Hash value 64");
          worker.postMessage(`setoption name MultiPV value ${BG_MULTI_PV}`);
          worker.postMessage("setoption name UCI_AnalyseMode value true");
          worker.postMessage("isready");
          return;
        }
        if (line === "readyok") {
          worker.onmessage = null;
          resolve();
        }
      };

      worker.onerror = () => {
        resetSharedBackgroundWorker();
        reject(new Error("Shared background worker failed"));
      };

      worker.postMessage("uci");
    });

    sharedBackgroundWorker = created;
    return created;
  })().catch((error) => {
    resetSharedBackgroundWorker();
    throw error;
  });

  return sharedBackgroundWorkerPromise;
}

const REPORT_CLASSIFICATION_ORDER: MoveClassification[] = [
  "brilliant",
  "great",
  "best",
  "excellent",
  "good",
  "inaccuracy",
  "mistake",
  "blunder",
  "book",
];

function buildGameStats(analyses: MoveAnalysis[], positions?: string[]): GameStats {
  const whiteMoves = analyses.filter((move) => move.turn === "w");
  const blackMoves = analyses.filter((move) => move.turn === "b");
  const whiteAccuracy =
    whiteMoves.length > 0
      ? whiteMoves.reduce((sum, move) => sum + move.accuracy, 0) / whiteMoves.length
      : 0;
  const blackAccuracy =
    blackMoves.length > 0
      ? blackMoves.reduce((sum, move) => sum + move.accuracy, 0) / blackMoves.length
      : 0;

  return {
    whiteAccuracy: Math.round(whiteAccuracy * 10) / 10,
    blackAccuracy: Math.round(blackAccuracy * 10) / 10,
    breakdown: REPORT_CLASSIFICATION_ORDER.map((classification) => ({
      classification,
      white: whiteMoves.filter((move) => move.classification === classification).length,
      black: blackMoves.filter((move) => move.classification === classification).length,
    })),
    phaseAccuracy: analyses.length > 0 ? computePhaseAccuracy(analyses, positions) : undefined,
    estimatedWhiteElo: null,
    estimatedBlackElo: null,
  };
}

function emptyCounts(): GameClassificationCounts {
  return {
    brilliant: 0,
    great: 0,
    best: 0,
    excellent: 0,
    good: 0,
    inaccuracy: 0,
    mistake: 0,
    blunder: 0,
    miss: 0,
    book: 0,
  };
}

function parseScore(line: string): number | null {
  const mateMatch = line.match(/\bscore mate (-?\d+)\b/);
  if (mateMatch) {
    const mate = parseInt(mateMatch[1], 10);
    return mate > 0 ? 100_000 - mate : -100_000 - mate;
  }
  const cpMatch = line.match(/\bscore cp (-?\d+)\b/);
  return cpMatch ? parseInt(cpMatch[1], 10) : null;
}

function normaliseScore(raw: number, turn: "w" | "b"): number {
  return turn === "w" ? raw : -raw;
}

function terminalSnapshot(fen: string): PositionEvaluationSnapshot {
  try {
    const board = new Chess(fen);
    if (board.moves().length > 0) return { fen, score: null, depth: 0 };
    if (board.isCheckmate()) {
      return { fen, score: board.turn() === "w" ? -99_999 : 99_999, depth: 0 };
    }
    return { fen, score: 0, depth: 0 };
  } catch {
    return { fen, score: null, depth: 0 };
  }
}

function resolvePlayedUci(
  fen: string,
  move: { san: string; from?: string; to?: string }
): string | null {
  if (move.from && move.to) return `${move.from}${move.to}`;
  try {
    const board = new Chess(fen);
    const played = board.move(move.san);
    if (!played) return null;
    return `${played.from}${played.to}${played.promotion ?? ""}`;
  } catch {
    return null;
  }
}

export function useGameAnalysis(
  positions: string[],
  moves: Array<{ san: string; ply: number; from?: string; to?: string }>,
  enabled = true,
  options?: {
    gameId?: string;
    cachedAnnotations?: StoredMoveAnnotation[] | null;
  }
): GameAnalysisResult {
  const workerRef = useRef<Worker | null>(null);
  const cancelRef = useRef(false);
  const bootIdRef = useRef(0);
  const analysisKey = `${options?.gameId ?? ""}:${positions.length}:${moves.length}`;

  const [workerReady, setWorkerReady] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [progress, setProgress] = useState(0);
  const [moveAnalyses, setMoveAnalyses] = useState<MoveAnalysis[]>([]);
  const [stats, setStats] = useState<GameStats | null>(null);
  const [snapshots, setSnapshots] = useState<PositionEvaluationSnapshot[]>([]);

  // Hydrate immediately if DB cached annotations exist!
  useEffect(() => {
    const cachedAnn = options?.cachedAnnotations;
    if (cachedAnn && cachedAnn.length > 0 && positions.length > 1) {
      const { moves: nextMoves, snapshots: nextSnapshots } = hydrateSnapshotsFromAnnotations(
        positions,
        cachedAnn
      );
      const nextStats = buildGameStats(nextMoves, positions);
      gameAnalysisCache.set(analysisKey, {
        moves: nextMoves,
        stats: nextStats,
        snapshots: nextSnapshots,
      });
      setMoveAnalyses(nextMoves);
      setStats(nextStats);
      setSnapshots(nextSnapshots);
      setProgress(100);
      setIsAnalyzing(false);
      return;
    }

    if (!enabled) return;
    const cached = gameAnalysisCache.get(analysisKey);
    if (!cached) return;

    setWorkerReady(false);
    setIsAnalyzing(false);
    setProgress(100);
    setMoveAnalyses(cached.moves);
    setStats(cached.stats);
    setSnapshots(cached.snapshots);
  }, [analysisKey, enabled, options?.cachedAnnotations, positions]);

  useEffect(() => {
    if (
      (options?.cachedAnnotations && options.cachedAnnotations.length > 0) ||
      (enabled && gameAnalysisCache.has(analysisKey))
    ) {
      cancelRef.current = true;
      bootIdRef.current += 1;
      setWorkerReady(false);
      setIsAnalyzing(false);
      return;
    }

    if (!enabled || typeof Worker === "undefined") {
      cancelRef.current = true;
      bootIdRef.current += 1;
      setWorkerReady(false);
      setIsAnalyzing(false);
      return;
    }

    const bootId = bootIdRef.current + 1;
    bootIdRef.current = bootId;
    cancelRef.current = false;
    setWorkerReady(false);

    void (async () => {
      try {
        const created = await ensureSharedBackgroundWorker();
        if (cancelRef.current || bootIdRef.current !== bootId) return;
        workerRef.current = created.worker;
        setWorkerReady(true);
      } catch {
        if (bootIdRef.current !== bootId) return;
        setWorkerReady(false);
        setIsAnalyzing(false);
      }
    })();

    return () => {
      cancelRef.current = true;
      if (bootIdRef.current === bootId) {
        setWorkerReady(false);
        setIsAnalyzing(false);
      }
      if (workerRef.current) {
        workerRef.current.postMessage("stop");
        workerRef.current.onmessage = null;
        workerRef.current.onerror = null;
        workerRef.current = null;
      }
    };
  }, [analysisKey, enabled, options?.cachedAnnotations]);

  useEffect(() => {
    if (options?.cachedAnnotations && options.cachedAnnotations.length > 0) return;
    if (!workerReady || !enabled || positions.length < 2 || moves.length === 0 || !workerRef.current)
      return;

    let cancelled = false;
    const worker = workerRef.current;

    function evalPosition(engine: Worker, fen: string): Promise<PositionEvaluationSnapshot> {
      return new Promise((resolve) => {
        const fallback = terminalSnapshot(fen);
        if (fallback.score !== null && fallback.depth === 0) {
          resolve(fallback);
          return;
        }

        let bestDepth = 0;
        const scores = new Map<number, number>();
        const topMoves = new Map<number, string>();

        const timeout = window.setTimeout(() => {
          worker.onmessage = null;
          resolve({
            fen,
            score: scores.has(1) ? scores.get(1)! : fallback.score,
            depth: bestDepth,
            topMove: topMoves.get(1),
            secondScore: scores.get(2),
          });
        }, BG_TIMEOUT_MS);

        worker.onmessage = (e: MessageEvent<string>) => {
          if (cancelled || cancelRef.current) {
            window.clearTimeout(timeout);
            worker.onmessage = null;
            resolve(fallback);
            return;
          }

          const line = typeof e.data === "string" ? e.data : "";

          if (line.startsWith("info") && line.includes("multipv")) {
            const depthMatch = line.match(/\bdepth (\d+)\b/);
            const mpvMatch = line.match(/\bmultipv (\d+)\b/);
            const pvMatch = line.match(/\bpv (.+)$/);
            const score = parseScore(line);
            const rawDepth = depthMatch ? parseInt(depthMatch[1], 10) : 0;
            const pvIndex = mpvMatch ? parseInt(mpvMatch[1], 10) : 0;

            if (!pvMatch || score === null || pvIndex < 1 || pvIndex > BG_MULTI_PV) return;
            if (rawDepth < bestDepth) return;

            if (rawDepth > bestDepth) {
              bestDepth = rawDepth;
              scores.clear();
              topMoves.clear();
            }

            try {
              const turn = new Chess(fen).turn();
              scores.set(pvIndex, normaliseScore(score, turn));
              topMoves.set(pvIndex, pvMatch[1].trim().split(/\s+/)[0]);
            } catch {
              scores.set(pvIndex, score);
              topMoves.set(pvIndex, pvMatch[1].trim().split(/\s+/)[0]);
            }
            return;
          }

          if (!line.startsWith("bestmove")) return;

          window.clearTimeout(timeout);
          worker.onmessage = null;
          resolve({
            fen,
            score: scores.has(1) ? scores.get(1)! : fallback.score,
            depth: bestDepth,
            topMove: topMoves.get(1),
            secondScore: scores.get(2),
          });
        };

        worker.postMessage("ucinewgame");
        worker.postMessage(`position fen ${fen}`);
        worker.postMessage(`go depth ${BG_DEPTH}`);
      });
    }

    async function analyze() {
      setIsAnalyzing(true);
      setProgress(0);
      setMoveAnalyses([]);
      setStats(null);
      setSnapshots([]);

      try {
        const total = positions.length;
        const nextSnapshots: PositionEvaluationSnapshot[] = new Array(total)
          .fill(null)
          .map((_, index) => ({ fen: positions[index], score: null, depth: 0 }));

        for (let i = 0; i < total; i++) {
          if (cancelled || cancelRef.current) break;
          nextSnapshots[i] = await evalPosition(worker, positions[i]);
          if (!cancelled) {
            setProgress(Math.round(((i + 1) / total) * 100));
            setSnapshots([...nextSnapshots]);
          }
        }

        if (cancelled || cancelRef.current) return;

        const analyses: MoveAnalysis[] = [];
        const stored: StoredMoveAnnotation[] = [];
        const whiteCounts = emptyCounts();
        const blackCounts = emptyCounts();

        for (let i = 0; i < moves.length; i++) {
          const previous = nextSnapshots[i];
          const current = nextSnapshots[i + 1];
          if (previous.score === null || current.score === null) continue;

          try {
            const playedUci = resolvePlayedUci(positions[i], moves[i]);
            if (!playedUci) continue;

            let turn: "w" | "b" = "w";
            try {
              turn = new Chess(positions[i]).turn();
            } catch {}

            const classification = classifyReviewedMove({
              parentFen: positions[i],
              currentFen: positions[i + 1],
              playedUci,
              previous,
              current,
            });
            if (!classification) continue;

            const accuracy = Math.max(
              0,
              Math.min(100, getMoveAccuracyFromScores(previous.score, current.score, turn))
            );
            analyses.push({
              ply: moves[i].ply,
              san: moves[i].san,
              turn,
              classification,
              accuracy,
            });

            const ck = classification as keyof GameClassificationCounts;
            if (turn === "w" && ck in whiteCounts) whiteCounts[ck]++;
            if (turn === "b" && ck in blackCounts) blackCounts[ck]++;

            stored.push({
              ply: moves[i].ply,
              san: moves[i].san,
              uci: playedUci,
              turn,
              scoreWhite: current.score,
              bestUci: previous.topMove,
              secondScoreWhite: previous.secondScore,
              classification: classification as StoredMoveAnnotation["classification"],
              accuracy: Math.round(accuracy * 10) / 10,
            });
          } catch {}
        }

        if (!cancelled) {
          setMoveAnalyses(analyses);
          setSnapshots([...nextSnapshots]);
          const nextStats = buildGameStats(analyses, positions);
          setStats(nextStats);
          setProgress(100);
          gameAnalysisCache.set(analysisKey, {
            moves: analyses,
            stats: nextStats,
            snapshots: [...nextSnapshots],
          });

          // Persist to Postgres so next open is instant!
          if (options?.gameId && stored.length > 0) {
            const opening = detectOpeningFromPositions(positions);
            const summary: GameAnalysisSummary = {
              whiteAccuracy: nextStats.whiteAccuracy,
              blackAccuracy: nextStats.blackAccuracy,
              whiteCounts,
              blackCounts,
              totalMoves: moves.length,
            };
            void getClientAuthHeaders().then((headers) =>
              fetch("/api/games/analysis", {
                method: "POST",
                headers: { "Content-Type": "application/json", ...headers },
                body: JSON.stringify({
                  gameId: options.gameId,
                  openingEco: opening?.eco ?? null,
                  openingName: opening?.name ?? null,
                  whiteAccuracy: nextStats.whiteAccuracy,
                  blackAccuracy: nextStats.blackAccuracy,
                  analysisSummary: summary,
                  annotations: stored,
                }),
              }).catch(() => undefined)
            );
          }
        }
      } catch {
        if (!cancelled) {
          setMoveAnalyses([]);
          setStats(buildGameStats([]));
        }
      } finally {
        if (!cancelled) setIsAnalyzing(false);
      }
    }

    void analyze();
    return () => {
      cancelled = true;
      if (workerRef.current === worker) {
        worker.postMessage("stop");
        worker.onmessage = null;
        worker.onerror = null;
      }
    };
  }, [analysisKey, workerReady, enabled, positions, moves, options?.gameId, options?.cachedAnnotations]);

  return {
    isAnalyzing,
    progress,
    moves: moveAnalyses,
    stats,
    positionEvals: snapshots.map((snapshot) => snapshot.score),
    snapshots,
  };
}
