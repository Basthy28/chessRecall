import type { MoveAnalysis } from "@/hooks/useGameAnalysis";
import type { PositionEvaluationSnapshot } from "@/lib/reviewReporter";
import type { StoredMoveAnnotation } from "@/types";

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
