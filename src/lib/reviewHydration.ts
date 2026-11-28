import type { MoveAnalysis, PhaseAccuracySummary } from "@/hooks/useGameAnalysis";
import type { PositionEvaluationSnapshot } from "@/lib/reviewReporter";
import type { StoredMoveAnnotation } from "@/types";

function countNonKingNonPawnPieces(fen: string): number {
  const boardPart = fen.split(" ")[0] ?? "";
  return boardPart.replace(/[^a-zA-Z]/g, "").replace(/[kKpP]/g, "").length;
}

export function viewerTurnForColor(
  viewerColor?: "white" | "black" | null
): "w" | "b" | null {
  if (viewerColor === "white") return "w";
  if (viewerColor === "black") return "b";
  return null;
}

export function isReviewErrorClassification(cls: string): boolean {
  return cls === "inaccuracy" || cls === "mistake" || cls === "blunder" || cls === "miss";
}

export function findAdjacentReviewError<
  T extends { ply: number; turn: "w" | "b"; classification: string }
>(
  moves: T[],
  currentPly: number,
  dir: -1 | 1,
  viewerColor?: "white" | "black" | null
): T | null {
  const turn = viewerTurnForColor(viewerColor);
  const ordered = dir === -1 ? [...moves].reverse() : moves;
  return (
    ordered.find(
      (m) =>
        (dir === -1 ? m.ply < currentPly : m.ply > currentPly) &&
        isReviewErrorClassification(m.classification) &&
        (!turn || m.turn === turn)
    ) ?? null
  );
}

export function computePhaseAccuracy(
  analyses: MoveAnalysis[],
  positions?: string[]
): PhaseAccuracySummary {
  const buckets = {
    opening: { wSum: 0, wN: 0, bSum: 0, bN: 0 },
    middlegame: { wSum: 0, wN: 0, bSum: 0, bN: 0 },
    endgame: { wSum: 0, wN: 0, bSum: 0, bN: 0 },
  };

  for (let i = 0; i < analyses.length; i++) {
    const a = analyses[i];
    const moveNumber = Math.ceil(a.ply / 2);
    const fen = positions && positions[a.ply - 1] ? positions[a.ply - 1] : null;
    const minorsAndMajors = fen ? countNonKingNonPawnPieces(fen) : null;

    const phase: "opening" | "middlegame" | "endgame" =
      moveNumber <= 12
        ? "opening"
        : minorsAndMajors !== null && minorsAndMajors <= 6
          ? "endgame"
          : "middlegame";

    const b = buckets[phase];
    if (a.turn === "w") {
      b.wSum += a.accuracy;
      b.wN++;
    } else {
      b.bSum += a.accuracy;
      b.bN++;
    }
  }

  const avg = (sum: number, n: number) =>
    n > 0 ? Math.round((sum / n) * 10) / 10 : null;

  return {
    opening: { white: avg(buckets.opening.wSum, buckets.opening.wN), black: avg(buckets.opening.bSum, buckets.opening.bN) },
    middlegame: { white: avg(buckets.middlegame.wSum, buckets.middlegame.wN), black: avg(buckets.middlegame.bSum, buckets.middlegame.bN) },
    endgame: { white: avg(buckets.endgame.wSum, buckets.endgame.wN), black: avg(buckets.endgame.bSum, buckets.endgame.bN) },
  };
}

export function hydrateSnapshotsFromAnnotations(
  positions: string[],
  cachedAnn: StoredMoveAnnotation[]
): {
  moves: MoveAnalysis[];
  snapshots: PositionEvaluationSnapshot[];
} {
  const moves: MoveAnalysis[] = cachedAnn.map((a) => ({
    ply: a.ply,
    san: a.san,
    turn: a.turn,
    classification: a.classification,
    accuracy: a.accuracy,
  }));

  // cachedAnn[i] holds the evaluation of move i (positions[i] -> positions[i + 1]):
  // - scoreWhite is the eval AFTER move i (belongs to positions[i + 1])
  // - bestUci / secondScoreWhite were evaluated BEFORE move i (belong to positions[i])
  const snapshots: PositionEvaluationSnapshot[] = positions.map((fen, idx) => {
    const prevMoveAnn = idx > 0 ? cachedAnn[idx - 1] : undefined;
    const nextMoveAnn = idx < cachedAnn.length ? cachedAnn[idx] : undefined;
    return {
      fen,
      score: idx === 0 ? 20 : (prevMoveAnn ? prevMoveAnn.scoreWhite : null),
      depth: 16,
      topMove: nextMoveAnn?.bestUci,
      secondScore: nextMoveAnn?.secondScoreWhite,
    };
  });

  return { moves, snapshots };
}
