/**
 * src/lib/ecoBook.ts
 * Local offline opening book lookup (exact FEN + 4-part normalized FEN).
 */
import { Chess } from "chess.js";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const ecoData = require("./ecoBook.json") as Record<string, { eco: string; name: string }>;

export interface OpeningInfo {
  eco: string;
  name: string;
}

let normalizedEcoMap: Map<string, OpeningInfo> | null = null;

function normalizeFen4(fen: string): string {
  return fen.split(" ").slice(0, 4).join(" ");
}

function getNormalizedMap(): Map<string, OpeningInfo> {
  if (normalizedEcoMap) return normalizedEcoMap;
  const map = new Map<string, OpeningInfo>();
  for (const [fen, entry] of Object.entries(ecoData)) {
    const key = normalizeFen4(fen);
    if (!map.has(key)) {
      map.set(key, entry);
    }
  }
  normalizedEcoMap = map;
  return map;
}

export function lookupOpening(fen: string): OpeningInfo | null {
  return ecoData[fen] ?? getNormalizedMap().get(normalizeFen4(fen)) ?? null;
}

export function isBookPosition(fen: string): boolean {
  return fen in ecoData || getNormalizedMap().has(normalizeFen4(fen));
}

export function detectOpeningFromPositions(positions: string[]): OpeningInfo | null {
  let latest: OpeningInfo | null = null;
  const maxCheck = Math.min(positions.length, 32);
  for (let i = 0; i < maxCheck; i++) {
    const hit = lookupOpening(positions[i]);
    if (hit) latest = hit;
  }
  return latest;
}

export function detectOpeningFromPgn(pgn: string): OpeningInfo | null {
  try {
    const chess = new Chess();
    chess.loadPgn(pgn, { strict: false });
    const moves = chess.history();
    const replay = new Chess();
    let latest: OpeningInfo | null = null;
    const maxCheck = Math.min(moves.length, 30);
    for (let i = 0; i < maxCheck; i++) {
      replay.move(moves[i]);
      const hit = lookupOpening(replay.fen());
      if (hit) latest = hit;
    }
    return latest;
  } catch {
    return null;
  }
}
