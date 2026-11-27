import { spawn } from "child_process";
import { Chess } from "chess.js";
import { ensureSchema, getPool, saveGameAnalysis } from "@/lib/localDb";
import { detectOpeningFromPositions } from "@/lib/ecoBook";
import { decodePgn } from "@/lib/pgnCodec";
import { classifyReviewedMove, getMoveAccuracyFromScores } from "@/lib/reviewReporter";
import type {
  GameAnalysisSummary,
  GameClassificationCounts,
  MoveClassification,
  StoredMoveAnnotation,
} from "@/types";

const STOCKFISH_PATH = process.env.STOCKFISH_PATH ?? "/usr/games/stockfish";
const MOVETIME_MS = Math.max(20, Number(process.env.BACKFILL_MOVETIME_MS ?? "35"));
const LIMIT = Math.max(1, Number(process.env.BACKFILL_LIMIT ?? "5000"));
const THREADS = Math.max(1, Math.min(4, Number(process.env.BACKFILL_THREADS ?? "2")));

interface Engine {
  listener?: (line: string) => void;
  send: (cmd: string) => void;
  kill: () => void;
}

async function createEngine(): Promise<Engine> {
  const proc = spawn(STOCKFISH_PATH);
  let buf = "";
  const eng: Engine = {
    send: (cmd) => proc.stdin.write(cmd + "\n"),
    kill: () => proc.kill(),
  };
  proc.stdout.on("data", (chunk: Buffer) => {
    buf += chunk.toString();
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const l of lines) {
      const t = l.trim();
      if (t) eng.listener?.(t);
    }
  });
  await new Promise<void>((res, rej) => {
    const t = setTimeout(() => rej(new Error("uciok timeout")), 15000);
    eng.listener = (l) => {
      if (l === "uciok") {
        clearTimeout(t);
        res();
      }
    };
    eng.send("uci");
  });
  eng.send(`setoption name Threads value ${THREADS}`);
  eng.send("setoption name Hash value 256");
  eng.send("setoption name MultiPV value 2");
  await new Promise<void>((res, rej) => {
    const t = setTimeout(() => rej(new Error("readyok timeout")), 15000);
    eng.listener = (l) => {
      if (l === "readyok") {
        clearTimeout(t);
        res();
      }
    };
    eng.send("isready");
  });
  return eng;
}

async function evalFen(
  eng: Engine,
  fen: string
): Promise<{ bestMove: string; bestScore: number; secondScore?: number }> {
  const chess = new Chess(fen);
  if (chess.isGameOver()) {
    return { bestMove: "", bestScore: chess.isCheckmate() ? -100000 : 0 };
  }
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("eval timeout")), 20000);
    let highestDepth = 0;
    const scores = new Map<number, number>();
    const moves = new Map<number, string>();
    eng.listener = (line) => {
      if (line.startsWith("info") && line.includes("multipv")) {
        const dm = line.match(/\bdepth (\d+)\b/);
        const mp = line.match(/\bmultipv (\d+)\b/);
        const pv = line.match(/\bpv (\S+)/);
        const mm = line.match(/\bscore mate (-?\d+)\b/);
        const cm = line.match(/\bscore cp (-?\d+)\b/);
        const depth = dm ? parseInt(dm[1], 10) : 0;
        const idx = mp ? parseInt(mp[1], 10) : 0;
        if (!pv || !idx || idx > 2) return;
        const score = mm
          ? parseInt(mm[1], 10) > 0
            ? 100000 - parseInt(mm[1], 10)
            : -100000 - parseInt(mm[1], 10)
          : cm
            ? parseInt(cm[1], 10)
            : null;
        if (score === null) return;
        if (depth >= highestDepth) {
          if (depth > highestDepth) highestDepth = depth;
          scores.set(idx, score);
          moves.set(idx, pv[1]);
        }
      } else if (line.startsWith("bestmove")) {
        clearTimeout(t);
        resolve({
          bestMove: moves.get(1) ?? "",
          bestScore: scores.get(1) ?? 0,
          secondScore: scores.get(2),
        });
      }
    };
    eng.send(`position fen ${fen}`);
    eng.send(`go movetime ${MOVETIME_MS}`);
  });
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

async function main() {
  await ensureSchema();
  const pool = getPool();
  const { rows } = await pool.query(
    `SELECT id, pgn FROM games WHERE annotations_json IS NULL ORDER BY played_at DESC LIMIT $1`,
    [LIMIT]
  );
  console.log(`[backfill-reports] Found ${rows.length} games to compute accuracy & annotations`);
  if (rows.length === 0) {
    await pool.end();
    return;
  }

  const eng = await createEngine();
  let done = 0;

  try {
    for (const row of rows) {
      try {
        const chess = new Chess();
        chess.loadPgn(decodePgn(String(row.pgn)), { strict: false });
        const history = chess.history({ verbose: true });
        if (history.length < 4) continue;

        const replay = new Chess();
        const positions: Array<{ fen: string; turn: "w" | "b"; san: string; uci: string }> = [];
        for (const mv of history) {
          positions.push({
            fen: replay.fen(),
            turn: replay.turn(),
            san: mv.san,
            uci: `${mv.from}${mv.to}${mv.promotion ?? ""}`,
          });
          replay.move(mv.san);
        }
        const finalFen = replay.fen();
        const finalTurn = replay.turn();
        const allFens = [...positions.map((p) => p.fen), finalFen];
        const opening = detectOpeningFromPositions(allFens);

        eng.send("ucinewgame");
        const evals: Array<{ bestMove: string; bestScore: number; secondScore?: number }> = [];
        for (const f of allFens) {
          evals.push(await evalFen(eng, f));
        }

        const stored: StoredMoveAnnotation[] = [];
        const whiteCounts = emptyCounts();
        const blackCounts = emptyCounts();
        let wSum = 0;
        let wN = 0;
        let bSum = 0;
        let bN = 0;

        for (let i = 0; i < positions.length; i++) {
          const p = positions[i];
          const nextFen = allFens[i + 1];
          const nextTurn: "w" | "b" = i + 1 < positions.length ? positions[i + 1].turn : finalTurn;
          const evBefore = evals[i];
          const evAfter = evals[i + 1];
          const prevScoreWhite = p.turn === "w" ? evBefore.bestScore : -evBefore.bestScore;
          const currScoreWhite = nextTurn === "w" ? evAfter.bestScore : -evAfter.bestScore;
          const secondScoreWhite =
            evBefore.secondScore !== undefined
              ? p.turn === "w"
                ? evBefore.secondScore
                : -evBefore.secondScore
              : undefined;

          const cls =
            classifyReviewedMove({
              parentFen: p.fen,
              currentFen: nextFen,
              playedUci: p.uci,
              previous: {
                fen: p.fen,
                score: prevScoreWhite,
                depth: 12,
                topMove: evBefore.bestMove,
                secondScore: secondScoreWhite,
              },
              current: {
                fen: nextFen,
                score: currScoreWhite,
                depth: 12,
                topMove: evAfter.bestMove,
              },
            }) ?? "good";

          const acc = Math.max(0, Math.min(100, getMoveAccuracyFromScores(prevScoreWhite, currScoreWhite, p.turn)));
          const ck = cls as keyof GameClassificationCounts;
          if (p.turn === "w") {
            if (ck in whiteCounts) whiteCounts[ck]++;
            wSum += acc;
            wN++;
          } else {
            if (ck in blackCounts) blackCounts[ck]++;
            bSum += acc;
            bN++;
          }

          stored.push({
            ply: i + 1,
            san: p.san,
            uci: p.uci,
            turn: p.turn,
            scoreWhite: currScoreWhite,
            bestUci: evBefore.bestMove || undefined,
            secondScoreWhite,
            classification: cls as MoveClassification,
            accuracy: Math.round(acc * 10) / 10,
          });
        }

        const whiteAccuracy = wN > 0 ? Math.round((wSum / wN) * 10) / 10 : null;
        const blackAccuracy = bN > 0 ? Math.round((bSum / bN) * 10) / 10 : null;
        const summary: GameAnalysisSummary = {
          whiteAccuracy: whiteAccuracy ?? 0,
          blackAccuracy: blackAccuracy ?? 0,
          whiteCounts,
          blackCounts,
          totalMoves: positions.length,
        };

        await saveGameAnalysis({
          gameId: String(row.id),
          openingEco: opening?.eco ?? null,
          openingName: opening?.name ?? null,
          whiteAccuracy,
          blackAccuracy,
          analysisSummary: summary,
          annotations: stored,
        });
        done++;
        if (done % 25 === 0) console.log(`[backfill-reports] ${done}/${rows.length}`);
      } catch {
        // skip single malformed game
      }
    }
  } finally {
    eng.kill();
    await pool.end();
  }
  console.log(`[backfill-reports] Finished: ${done} games enriched`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
