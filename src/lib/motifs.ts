import { Chess, type Color, type PieceSymbol, type Square } from "chess.js";
import { isSacrificeMove } from "@/lib/analysis";
import type { PuzzlePhase } from "@/types";

const PIECE_VALUE: Record<PieceSymbol, number> = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
  k: 99,
};

export const MOTIF_META: Record<string, { label: string; color: string }> = {
  mate: { label: "Checkmate", color: "#f05149" },
  sacrifice: { label: "Sacrifice", color: "#1baca6" },
  fork: { label: "Fork", color: "#c0a060" },
  pin: { label: "Pin / Skewer", color: "#7fb7d6" },
  "hanging-piece": { label: "Hanging Piece", color: "#81b64c" },
  "discovered-attack": { label: "Discovered", color: "#e8b84b" },
  "back-rank": { label: "Back Rank", color: "#e8802a" },
  promotion: { label: "Promotion", color: "#a56de2" },
  "defensive-resource": { label: "Defense", color: "#5c8fe0" },
  "missed-win": { label: "Missed Win", color: "#f05149" },
  "only-move": { label: "Only Move", color: "#c0a060" },
  "opening-trap": { label: "Opening", color: "#b09f87" },
  endgame: { label: "Endgame", color: "#4a9e8e" },
};

function opposite(c: Color): Color {
  return c === "w" ? "b" : "w";
}

function getSliderDirections(type: PieceSymbol): Array<[number, number]> {
  if (type === "b") return [[1, 1], [1, -1], [-1, 1], [-1, -1]];
  if (type === "r") return [[1, 0], [-1, 0], [0, 1], [0, -1]];
  if (type === "q") return [[1, 1], [1, -1], [-1, 1], [-1, -1], [1, 0], [-1, 0], [0, 1], [0, -1]];
  return [];
}

function squareCoords(sq: string): [number, number] {
  return [sq.charCodeAt(0) - 97, parseInt(sq[1], 10) - 1];
}

function coordsSquare(f: number, r: number): Square | null {
  if (f < 0 || f > 7 || r < 0 || r > 7) return null;
  return `${String.fromCharCode(97 + f)}${r + 1}` as Square;
}

function createsPinOrSkewer(board: Chess, movedSquare: Square, attackerColor: Color): boolean {
  const piece = board.get(movedSquare);
  if (!piece || (piece.type !== "b" && piece.type !== "r" && piece.type !== "q")) return false;
  const enemy = opposite(attackerColor);
  const [f0, r0] = squareCoords(movedSquare);

  for (const [df, dr] of getSliderDirections(piece.type)) {
    let first: { type: PieceSymbol; color: Color } | null = null;
    for (let step = 1; step < 8; step++) {
      const sq = coordsSquare(f0 + df * step, r0 + dr * step);
      if (!sq) break;
      const occupant = board.get(sq);
      if (!occupant) continue;
      if (!first) {
        if (occupant.color !== enemy) break;
        first = occupant;
      } else {
        if (occupant.color === enemy && (occupant.type === "k" || occupant.type === "q" || PIECE_VALUE[occupant.type] > PIECE_VALUE[first.type])) {
          return true;
        }
        break;
      }
    }
  }
  return false;
}

export function detectPuzzleMotifs(params: {
  fen: string;
  solutionMove: string;
  solutionLineUci?: string[];
  evalBefore: number;
  evalSecondBest?: number | null;
  phase: PuzzlePhase;
}): string[] {
  const motifs = new Set<string>();
  const { fen, solutionMove, solutionLineUci = [], evalBefore, evalSecondBest, phase } = params;

  if (phase === "opening") motifs.add("opening-trap");
  if (phase === "endgame") motifs.add("endgame");
  if (Math.abs(evalBefore) >= 90_000 && evalBefore > 0) motifs.add("mate");
  if (evalSecondBest !== undefined && evalSecondBest !== null && Math.abs(evalBefore - evalSecondBest) >= 150) {
    motifs.add("only-move");
  }
  if (evalBefore >= 250 && evalBefore < 90_000) {
    motifs.add("missed-win");
  } else if (evalBefore <= -80) {
    motifs.add("defensive-resource");
  }

  try {
    const chess = new Chess(fen);
    const moverColor = chess.turn();
    const enemyColor = opposite(moverColor);

    if (solutionMove && isSacrificeMove(fen, solutionMove)) {
      motifs.add("sacrifice");
    }

    const line = solutionLineUci.length > 0 ? solutionLineUci : (solutionMove ? [solutionMove] : []);
    for (const uci of line) {
      if (uci.length > 4) motifs.add("promotion");
    }

    if (solutionMove && solutionMove.length >= 4) {
      const from = solutionMove.slice(0, 2) as Square;
      const to = solutionMove.slice(2, 4) as Square;
      const promotion = solutionMove.length > 4 ? (solutionMove[4] as PieceSymbol) : undefined;
      const targetBefore = chess.get(to);
      const attackersBefore = chess.attackers(to, enemyColor).length;

      const played = chess.move({ from, to, promotion });
      if (played) {
        if (chess.isCheckmate()) {
          motifs.add("mate");
          const rank = to[1];
          if (rank === "1" || rank === "8") motifs.add("back-rank");
        }

        // Hanging piece capture
        if (targetBefore && PIECE_VALUE[targetBefore.type] >= 3 && attackersBefore === 0) {
          motifs.add("hanging-piece");
        }

        // Fork check: moved piece attacks >= 2 valuable enemy pieces (or king + piece)
        const movedPieceValue = PIECE_VALUE[played.piece];
        let valuableTargets = 0;
        const boardRows = chess.board();
        for (const row of boardRows) {
          for (const sqPiece of row) {
            if (!sqPiece || sqPiece.color !== enemyColor) continue;
            const enemySq = sqPiece.square;
            // Check if moved piece attacks enemySq directly using pseudo-attack via chess.attackers
            // Note: chess.attackers(enemySq, moverColor) checks all our attackers; verify if `to` is among them
            const ourAttackers = chess.attackers(enemySq, moverColor);
            if (ourAttackers.includes(to)) {
              const val = PIECE_VALUE[sqPiece.type];
              if (sqPiece.type === "k" || val > movedPieceValue || chess.attackers(enemySq, enemyColor).length === 0) {
                if (sqPiece.type !== "p") valuableTargets++;
              }
            }
          }
        }
        if (valuableTargets >= 2) {
          motifs.add("fork");
        }

        // Pin or skewer
        if (createsPinOrSkewer(chess, to, moverColor)) {
          motifs.add("pin");
        }

        // Discovered check/attack if check occurs from a square different than `to`
        if (chess.inCheck()) {
          let kingSq: Square | null = null;
          for (const row of boardRows) {
            for (const sqPiece of row) {
              if (sqPiece && sqPiece.color === enemyColor && sqPiece.type === "k") {
                kingSq = sqPiece.square;
              }
            }
          }
          if (kingSq) {
            const checkers = chess.attackers(kingSq, moverColor);
            if (checkers.some((sq) => sq !== to)) {
              motifs.add("discovered-attack");
            }
          }
        }
      }
    }
  } catch {
    // Non-fatal: keep already detected motifs
  }

  return Array.from(motifs).slice(0, 5);
}
