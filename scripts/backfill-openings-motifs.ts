import { readFileSync, existsSync } from "fs";
import { resolve } from "path";
{
  const envPath = resolve(process.cwd(), ".env");
  const envLocalPath = resolve(process.cwd(), ".env.local");
  for (const p of [envPath, envLocalPath]) {
    if (!existsSync(p)) continue;
    for (const line of readFileSync(p, "utf-8").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key && process.env[key] === undefined) process.env[key] = val;
    }
  }
}

import { ensureSchema, getPool } from "@/lib/localDb";
import { detectOpeningFromPgn } from "@/lib/ecoBook";
import { detectPuzzleMotifs } from "@/lib/motifs";
import { decodePgn } from "@/lib/pgnCodec";
import type { PuzzlePhase } from "@/types";

async function main() {
  await ensureSchema();
  const pool = getPool();

  console.log("[backfill] Enriching games without opening_eco…");
  const { rows: games } = await pool.query(
    `SELECT id, pgn FROM games WHERE opening_eco IS NULL`
  );
  let gamesUpdated = 0;
  for (const g of games) {
    try {
      const opening = detectOpeningFromPgn(decodePgn(String(g.pgn)));
      if (opening) {
        await pool.query(
          `UPDATE games SET opening_eco = $2, opening_name = $3 WHERE id = $1`,
          [g.id, opening.eco, opening.name]
        );
        gamesUpdated++;
      }
    } catch {
      // skip
    }
  }
  console.log(`[backfill] Games updated: ${gamesUpdated} / ${games.length}`);

  console.log("[backfill] Enriching puzzles with motifs and opening info…");
  const { rows: puzzles } = await pool.query(
    `SELECT p.id, p.fen, p.solution_move, p.solution_line_uci, p.eval_before, p.eval_second_best, p.phase,
            g.opening_eco AS g_eco, g.opening_name AS g_name
     FROM puzzles p
     JOIN games g ON g.id = p.game_id
     WHERE cardinality(p.motifs) = 0 OR p.opening_eco IS NULL`
  );
  let puzzlesUpdated = 0;
  for (const p of puzzles) {
    const motifs = detectPuzzleMotifs({
      fen: String(p.fen),
      solutionMove: String(p.solution_move),
      solutionLineUci: Array.isArray(p.solution_line_uci) ? (p.solution_line_uci as string[]) : [],
      evalBefore: Number(p.eval_before),
      evalSecondBest: p.eval_second_best !== null ? Number(p.eval_second_best) : null,
      phase: p.phase as PuzzlePhase,
    });
    await pool.query(
      `UPDATE puzzles
       SET motifs = $2,
           opening_eco = COALESCE(opening_eco, $3),
           opening_name = COALESCE(opening_name, $4)
       WHERE id = $1`,
      [p.id, motifs, p.g_eco ?? null, p.g_name ?? null]
    );
    puzzlesUpdated++;
  }
  console.log(`[backfill] Puzzles updated: ${puzzlesUpdated} / ${puzzles.length}`);
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
