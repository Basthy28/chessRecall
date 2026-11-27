// ── Load .env.local for standalone worker process ──────────────────
import { readFileSync, existsSync } from "fs";
import { resolve } from "path";
{
  const envPath = resolve(process.cwd(), ".env.local");
  if (existsSync(envPath)) {
    const lines = readFileSync(envPath, "utf-8").split(/\r?\n/);
    for (const line of lines) {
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

import { Worker, Job } from "bullmq";
import IORedis from "ioredis";
import { Chess } from "chess.js";
import { spawn } from "child_process";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const initEngine = require("stockfish") as (
  enginePath?: string | null
) => Promise<StockfishEngine>;

import type {
  AnalyzeGameJobData,
  AnalyzeGameJobResult,
  GameAnalysisSummary,
  GameClassificationCounts,
  GameStatus,
  MoveClassification,
  Puzzle,
  PuzzlePhase,
  PuzzleTrainingKind,
  StoredMoveAnnotation,
} from "@/types";
import { DEFAULT_VALIDATOR_CONFIG } from "@/types";
import { getExpectedPoints } from "@/lib/analysis";
import { ANALYZE_QUEUE_NAME } from "@/lib/constants";
import { detectOpeningFromPositions } from "@/lib/ecoBook";
import {
  deletePuzzlesForGame,
  insertPuzzle,
  saveGameAnalysis,
  snapshotPuzzleProgressForGame,
  updateGameStatus,
} from "@/lib/localDb";
import { detectPuzzleMotifs } from "@/lib/motifs";
import { decodePgn } from "@/lib/pgnCodec";
import { classifyReviewedMove, getMoveAccuracyFromScores } from "@/lib/reviewReporter";
import { startAutoSync } from "./autoSync.worker";

interface StockfishEngine {
  listener?: (line: string) => void;
  sendCommand: (cmd: string) => void;
  terminate?: () => void;
}

interface Position {
  fen: string;
  movePlayed: string;
  san: string;
  moveNumber: number;
  turn: "w" | "b";
}

interface EvalLine {
  move: string;
  score: number;
  pv: string[];
}

interface EvalResult {
  best: EvalLine;
  second: EvalLine | null;
  lines: EvalLine[];
}

const ENGINE_MODE = (process.env.ENGINE_MODE ?? "wasm") as "native" | "wasm";
const STOCKFISH_THREADS = Math.max(1, Number(process.env.STOCKFISH_THREADS ?? "1"));
const STOCKFISH_HASH_MB = Math.max(64, Number(process.env.STOCKFISH_HASH_MB ?? "512"));
const STOCKFISH_PATH = process.env.STOCKFISH_PATH ?? "/usr/games/stockfish";
const LEGACY_STOCKFISH_MOVETIME_MS = process.env.STOCKFISH_MOVETIME_MS
  ? Number(process.env.STOCKFISH_MOVETIME_MS)
  : null;
const STOCKFISH_SCAN_MOVETIME_MS = Math.max(
  0,
  Number(process.env.STOCKFISH_SCAN_MOVETIME_MS ?? LEGACY_STOCKFISH_MOVETIME_MS ?? "700")
);
const STOCKFISH_VALIDATION_MOVETIME_MS = Math.max(
  0,
  Number(
    process.env.STOCKFISH_VALIDATION_MOVETIME_MS ??
      LEGACY_STOCKFISH_MOVETIME_MS ??
      "1400"
  )
);
const ENV_DEPTH = process.env.ANALYSIS_DEPTH ? Number(process.env.ANALYSIS_DEPTH) : null;
const WORKER_CONCURRENCY = Math.max(1, Number(process.env.WORKER_CONCURRENCY ?? "1"));
const PUZZLE_MIN_EVAL_DROP_CP = Math.max(
  1,
  Number(process.env.PUZZLE_MIN_EVAL_DROP_CP ?? DEFAULT_VALIDATOR_CONFIG.minEvalDrop)
);
const PUZZLE_MIN_SOLUTION_GAP_CP = Math.max(
  1,
  Number(process.env.PUZZLE_MIN_SOLUTION_GAP_CP ?? DEFAULT_VALIDATOR_CONFIG.minSolutionGap)
);
const PUZZLE_MIN_WIN_CHANCE = Math.min(
  1,
  Math.max(0, Number(process.env.PUZZLE_MIN_WIN_CHANCE ?? "0.12"))
);
const PUZZLE_PRACTICE_MIN_EVAL_DROP_CP = Math.max(
  1,
  Number(process.env.PUZZLE_PRACTICE_MIN_EVAL_DROP_CP ?? "90")
);
const PUZZLE_PRACTICE_MIN_SOLUTION_GAP_CP = Math.max(
  1,
  Number(process.env.PUZZLE_PRACTICE_MIN_SOLUTION_GAP_CP ?? "60")
);
const PUZZLE_PRACTICE_MIN_WIN_CHANCE_LOSS = Math.min(
  1,
  Math.max(0, Number(process.env.PUZZLE_PRACTICE_MIN_WIN_CHANCE_LOSS ?? "0.08"))
);
const MATE_SCORE = 100_000;
const MATE_THRESHOLD = 90_000;

const _nativeFetch: typeof fetch | undefined =
  typeof globalThis.fetch === "function"
    ? globalThis.fetch.bind(globalThis)
    : undefined;

function createWorkerRedis(): IORedis {
  const redisUrl = process.env.REDIS_URL?.trim();
  const tls = process.env.REDIS_TLS === "true" ? {} : undefined;

  if (redisUrl) {
    return new IORedis(redisUrl, {
      maxRetriesPerRequest: null,
      ...(tls ? { tls } : {}),
    });
  }

  return new IORedis({
    host: process.env.REDIS_HOST ?? "127.0.0.1",
    port: Number(process.env.REDIS_PORT ?? 6379),
    password: process.env.REDIS_PASSWORD,
    maxRetriesPerRequest: null,
    ...(tls ? { tls } : {}),
  });
}

const redisConnection = createWorkerRedis();

async function setGameStatus(gameId: string, status: GameStatus): Promise<void> {
  try {
    await updateGameStatus(gameId, status);
  } catch (err) {
    console.error(`[worker] failed to set game ${gameId} status=${status}:`, err);
  }
}

function pvToSan(fen: string, pvUci: string[]): string[] {
  const chess = new Chess(fen);
  const sans: string[] = [];
  for (const uci of pvUci) {
    try {
      const m = chess.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        promotion: uci.length > 4 ? uci[4] : undefined,
      });
      if (!m) break;
      sans.push(m.san);
    } catch {
      break;
    }
  }
  return sans;
}

async function validatePuzzleLine(
  engine: StockfishEngine,
  initialFen: string,
  pvUci: string[],
  engineDepth: number,
  minGapCp: number,
  validationMultiPv: number,
  rootEval?: EvalResult
): Promise<string[]> {
  const validUci: string[] = [];
  const chess = new Chess(initialFen);

  for (let i = 0; i < pvUci.length; i++) {
    const moveUci = pvUci[i];
    const isPlayerTurn = i % 2 === 0;
    const currentFen = chess.fen();
    try {
      const legalMoveCount = countLegalMoves(currentFen);
      const ev =
        i === 0 && rootEval
          ? rootEval
          : await evaluatePosition(
              engine,
              currentFen,
              engineDepth,
              validationMultiPv,
              STOCKFISH_VALIDATION_MOVETIME_MS
            );

      if (ev.best.move !== moveUci) break;

      if (isPlayerTurn) {
        if (legalMoveCount > 1 && ev.lines.length < 2 && !isWinningMateScore(ev.best.score)) {
          break;
        }
        const alternativeLines = ev.lines.slice(1);
        const bestAlternative = alternativeLines[0] ?? null;
        const gap = bestAlternative ? ev.best.score - bestAlternative.score : MATE_SCORE;
        const ambiguousMate =
          isWinningMateScore(ev.best.score) &&
          alternativeLines.some((line) => isWinningMateScore(line.score));
        if (gap < minGapCp || ambiguousMate) break;
      }
    } catch {
      break;
    }

    try {
      const m = chess.move({
        from: moveUci.slice(0, 2),
        to: moveUci.slice(2, 4),
        promotion: moveUci.length > 4 ? moveUci[4] : undefined,
      });
      if (!m) break;
    } catch {
      break;
    }

    validUci.push(moveUci);
  }

  if (validUci.length % 2 === 0) validUci.pop();
  if (validUci.length < 1) return [];
  return validUci;
}

function spawnNativeEngine(): StockfishEngine {
  const proc = spawn(STOCKFISH_PATH);
  let buf = "";

  const engine: StockfishEngine = {
    sendCommand(cmd: string) {
      proc.stdin.write(cmd + "\n");
    },
    terminate() {
      proc.kill();
    },
  };

  proc.stdout.on("data", (chunk: Buffer) => {
    buf += chunk.toString();
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed) engine.listener?.(trimmed);
    }
  });

  proc.stderr.on("data", (d: Buffer) =>
    console.warn("[worker][stockfish stderr]", d.toString().trim())
  );

  return engine;
}

async function initStockfish(): Promise<StockfishEngine> {
  let engine: StockfishEngine;

  if (ENGINE_MODE === "native") {
    engine = spawnNativeEngine();
  } else {
    const engineVariant = STOCKFISH_THREADS > 1 ? "full" : "lite-single";
    engine = await initEngine(engineVariant);
    if (_nativeFetch && typeof globalThis.fetch !== "function") {
      Object.defineProperty(globalThis, "fetch", {
        value: _nativeFetch,
        writable: true,
        configurable: true,
      });
    }
  }

  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Stockfish uciok timeout")), 30_000);
    engine.listener = (line: string) => {
      if (line === "uciok") {
        clearTimeout(timeout);
        resolve();
      }
    };
    engine.sendCommand("uci");
  });

  engine.sendCommand(`setoption name Threads value ${STOCKFISH_THREADS}`);
  engine.sendCommand(`setoption name Hash value ${STOCKFISH_HASH_MB}`);
  engine.sendCommand("setoption name UCI_AnalyseMode value true");

  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Stockfish readyok timeout")), 30_000);
    engine.listener = (line: string) => {
      if (line === "readyok") {
        clearTimeout(timeout);
        resolve();
      }
    };
    engine.sendCommand("isready");
  });

  engine.sendCommand("ucinewgame");
  return engine;
}

function isMateScore(score: number): boolean {
  return Math.abs(score) >= MATE_THRESHOLD;
}

function isWinningMateScore(score: number): boolean {
  return isMateScore(score) && score > 0;
}

function getTerminalEval(fen: string): EvalResult | null {
  try {
    const chess = new Chess(fen);
    if (!chess.isGameOver()) return null;
    const score = chess.isCheckmate() ? -MATE_SCORE : 0;
    return {
      best: { move: "", score, pv: [] },
      second: null,
      lines: [{ move: "", score, pv: [] }],
    };
  } catch {
    return null;
  }
}

function getPlayedScoreCp(evalAfter: EvalResult): number {
  return -evalAfter.best.score;
}

function getWinChanceLoss(bestScore: number, playedScore: number): number {
  return Math.max(0, getExpectedPoints(bestScore) - getExpectedPoints(playedScore));
}

function countLegalMoves(fen: string): number {
  try {
    return new Chess(fen).moves().length;
  } catch {
    return 0;
  }
}

function applyUciMoveToFen(fen: string, uciMove: string): string | null {
  try {
    const chess = new Chess(fen);
    const moved = chess.move({
      from: uciMove.slice(0, 2),
      to: uciMove.slice(2, 4),
      promotion: uciMove.length > 4 ? uciMove[4] : undefined,
    });
    return moved ? chess.fen() : null;
  } catch {
    return null;
  }
}

function getSolutionGapCp(evalBefore: EvalResult, legalMoveCount?: number): number {
  if (evalBefore.second === null) {
    return legalMoveCount !== undefined && legalMoveCount > 1 ? 0 : MATE_SCORE;
  }
  return evalBefore.best.score - evalBefore.second.score;
}

function movesEquivalent(left: string, right: string): boolean {
  return left === right || left.slice(0, 4) === right.slice(0, 4);
}

function hasAlternativeWinningMate(evalBefore: EvalResult): boolean {
  return evalBefore.lines.slice(1).some((line) => isWinningMateScore(line.score));
}

function isOnlyMoveOrMate(
  evalBefore: EvalResult,
  minSolutionGap: number,
  legalMoveCount?: number
): boolean {
  const bestIsWinningMate = isWinningMateScore(evalBefore.best.score);
  const alternativeLines = evalBefore.lines.slice(1);

  if (
    legalMoveCount !== undefined &&
    legalMoveCount > 1 &&
    alternativeLines.length === 0 &&
    !bestIsWinningMate
  ) {
    return false;
  }

  const secondIsWinningMate = alternativeLines.some((line) => isWinningMateScore(line.score));
  if (bestIsWinningMate && secondIsWinningMate) return false;

  return (
    isMateScore(evalBefore.best.score) ||
    getSolutionGapCp(evalBefore, legalMoveCount) >= minSolutionGap
  );
}

function isClearPracticeBestMove(
  evalBefore: EvalResult,
  minSolutionGap: number,
  legalMoveCount?: number
): boolean {
  if (isWinningMateScore(evalBefore.best.score)) {
    return !hasAlternativeWinningMate(evalBefore);
  }
  return getSolutionGapCp(evalBefore, legalMoveCount) >= minSolutionGap;
}

async function revalidateCandidateEvals(
  engine: StockfishEngine,
  fen: string,
  playedMove: string,
  engineDepth: number,
  multiPv: number
): Promise<{ evalBefore: EvalResult; evalAfter: EvalResult; legalMoveCount: number } | null> {
  const legalMoveCount = countLegalMoves(fen);
  if (legalMoveCount <= 1) return null;

  const evalBefore = await evaluatePosition(
    engine,
    fen,
    engineDepth,
    Math.max(3, multiPv),
    STOCKFISH_VALIDATION_MOVETIME_MS
  );

  const playedFen = applyUciMoveToFen(fen, playedMove);
  if (!playedFen) return null;

  const evalAfter = await evaluatePosition(
    engine,
    playedFen,
    engineDepth,
    Math.max(2, multiPv),
    STOCKFISH_VALIDATION_MOVETIME_MS
  );

  return { evalBefore, evalAfter, legalMoveCount };
}

async function evaluatePosition(
  engine: StockfishEngine,
  fen: string,
  depth: number,
  multiPv: number,
  movetimeMs = 0
): Promise<EvalResult> {
  const terminalEval = getTerminalEval(fen);
  if (terminalEval) return terminalEval;

  return new Promise<EvalResult>((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error(`evaluatePosition timeout for FEN: ${fen}`)),
      120_000
    );

    const pvBest = new Map<number, EvalLine>();
    let highestDepthSeen = 0;

    engine.listener = (line: string) => {
      if (line === "readyok") {
        engine.sendCommand(`position fen ${fen}`);
        const goCmd = movetimeMs > 0 ? `go movetime ${movetimeMs}` : `go depth ${depth}`;
        engine.sendCommand(goCmd);
        return;
      }

      if (line.startsWith("info") && line.includes("multipv")) {
        const depthMatch = line.match(/\bdepth (\d+)\b/);
        const currentDepth = depthMatch ? parseInt(depthMatch[1], 10) : 0;
        const multipvMatch = line.match(/\bmultipv (\d+)\b/);
        const pvIndex = multipvMatch ? parseInt(multipvMatch[1], 10) : null;
        if (!pvIndex || pvIndex > multiPv) return;

        let score: number | null = null;
        const mateMatch = line.match(/\bscore mate (-?\d+)\b/);
        const cpMatch = line.match(/\bscore cp (-?\d+)\b/);
        if (mateMatch) {
          const mateIn = parseInt(mateMatch[1], 10);
          score = mateIn > 0 ? 100_000 - mateIn : -100_000 - mateIn;
        } else if (cpMatch) {
          score = parseInt(cpMatch[1], 10);
        }
        if (score === null) return;

        const pvMatch = line.match(/\bpv (.+)$/);
        if (!pvMatch) return;
        const pv = pvMatch[1].trim().split(/\s+/).filter(Boolean).slice(0, 8);
        const move = pv[0];
        if (!move) return;

        if (currentDepth >= highestDepthSeen) {
          if (currentDepth > highestDepthSeen) highestDepthSeen = currentDepth;
          pvBest.set(pvIndex, { move, score, pv });
        }
      } else if (line.startsWith("bestmove")) {
        clearTimeout(timeout);
        if (pvBest.size === 0) {
          reject(new Error(`No eval data for FEN: ${fen}`));
          return;
        }
        const lines = Array.from(pvBest.entries())
          .sort((left, right) => left[0] - right[0])
          .map(([, value]) => value);
        const best = lines[0];
        if (!best) {
          reject(new Error("Missing pvBest[1]"));
          return;
        }
        resolve({ best, second: lines[1] ?? null, lines });
      }
    };

    engine.sendCommand(`setoption name MultiPV value ${multiPv}`);
    engine.sendCommand("isready");
  });
}

function parsePgn(pgn: string): Position[] {
  const chess = new Chess();
  chess.loadPgn(pgn, { strict: false });
  const history = chess.history({ verbose: true });
  const positions: Position[] = [];
  const replay = new Chess();

  for (const move of history) {
    positions.push({
      fen: replay.fen(),
      movePlayed: move.lan,
      san: move.san,
      moveNumber: replay.moveNumber(),
      turn: replay.turn(),
    });
    replay.move(move.san);
  }

  positions.push({
    fen: replay.fen(),
    movePlayed: "",
    san: "",
    moveNumber: replay.moveNumber(),
    turn: replay.turn(),
  });

  return positions;
}

function uciToSanSafe(fen: string, uciMove: string): string {
  try {
    const chess = new Chess(fen);
    const result = chess.move({
      from: uciMove.slice(0, 2),
      to: uciMove.slice(2, 4),
      promotion: uciMove.length > 4 ? uciMove[4] : undefined,
    });
    return result ? result.san : uciMove;
  } catch {
    return uciMove;
  }
}

function uciToSan(fen: string, uciMove: string): string {
  const chess = new Chess(fen);
  const result = chess.move({
    from: uciMove.slice(0, 2),
    to: uciMove.slice(2, 4),
    promotion: uciMove.length > 4 ? uciMove[4] : undefined,
  });
  if (!result) throw new Error(`Invalid UCI move ${uciMove} in position ${fen}`);
  return result.san;
}

function detectPhase(fen: string, moveNumber: number): PuzzlePhase {
  if (moveNumber <= 15) return "opening";
  const piecePlacement = fen.split(" ")[0];
  let pieceCount = 0;
  for (const ch of piecePlacement) {
    if (/[a-zA-Z]/.test(ch) && ch.toLowerCase() !== "k") pieceCount++;
  }
  if (pieceCount <= 7) return "endgame";
  return "middlegame";
}

function isPuzzleCandidate(params: {
  evalBefore: EvalResult;
  evalAfter: EvalResult;
  minEvalDrop: number;
  minSolutionGap: number;
  minWinChance: number;
  legalMoveCount?: number;
}): boolean {
  const { evalBefore, evalAfter, minEvalDrop, minSolutionGap, minWinChance, legalMoveCount } = params;
  const bestScore = evalBefore.best.score;
  const bestIsWinningMate = isMateScore(bestScore) && bestScore > 0;

  if (!bestIsWinningMate && legalMoveCount !== undefined && legalMoveCount < 3) return false;
  if (!isOnlyMoveOrMate(evalBefore, minSolutionGap, legalMoveCount)) return false;

  const playedScore = getPlayedScoreCp(evalAfter);
  const evalDropCp = bestScore - playedScore;
  const winBefore = getExpectedPoints(bestScore);
  const playedIsLosingMate = isMateScore(playedScore) && playedScore < 0;
  const playedStillWinningMate = isMateScore(playedScore) && playedScore > 0;
  const missedWinningMate = bestIsWinningMate && !playedStillWinningMate;

  if (winBefore < minWinChance && !bestIsWinningMate && !playedIsLosingMate) return false;
  if (missedWinningMate || playedIsLosingMate) return true;
  return evalDropCp >= minEvalDrop;
}

function isPracticeCandidate(params: {
  evalBefore: EvalResult;
  evalAfter: EvalResult;
  minEvalDrop: number;
  minSolutionGap: number;
  minWinChanceLoss: number;
  legalMoveCount?: number;
}): boolean {
  const { evalBefore, evalAfter, minEvalDrop, minSolutionGap, minWinChanceLoss, legalMoveCount } = params;
  if (!isClearPracticeBestMove(evalBefore, minSolutionGap, legalMoveCount)) return false;

  const bestScore = evalBefore.best.score;
  const playedScore = getPlayedScoreCp(evalAfter);
  const evalDropCp = bestScore - playedScore;
  const winChanceLoss = getWinChanceLoss(bestScore, playedScore);

  const bestIsWinningMate = isWinningMateScore(bestScore);
  const playedIsLosingMate = isMateScore(playedScore) && playedScore < 0;
  const playedStillWinningMate = isWinningMateScore(playedScore);
  const missedWinningMate = bestIsWinningMate && !playedStillWinningMate;

  if (missedWinningMate || playedIsLosingMate) return true;
  return evalDropCp >= minEvalDrop && winChanceLoss >= minWinChanceLoss;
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

const worker = new Worker<AnalyzeGameJobData, AnalyzeGameJobResult>(
  ANALYZE_QUEUE_NAME,
  async (job: Job<AnalyzeGameJobData>) => {
    const { gameId, userId, pgn, playerColor } = job.data;
    console.log(`[worker] Processing job ${job.id} — game ${gameId}`);
    await updateGameStatus(gameId, "processing");

    let engine: StockfishEngine | null = null;
    let puzzlesFound = 0;
    let puzzlesValidated = 0;

    try {
      const positions = parsePgn(decodePgn(pgn));
      const moveCount = positions.length - 1;
      const detectedOpening = detectOpeningFromPositions(positions.map((p) => p.fen));

      engine = await initStockfish();

      const config = {
        ...DEFAULT_VALIDATOR_CONFIG,
        ...(ENV_DEPTH !== null ? { analysisDepth: ENV_DEPTH } : {}),
        minEvalDrop: PUZZLE_MIN_EVAL_DROP_CP,
        minSolutionGap: PUZZLE_MIN_SOLUTION_GAP_CP,
      };
      const playerTurn = playerColor === "white" ? "w" : "b";

      const allEvals: (EvalResult | null)[] = new Array(positions.length).fill(null);

      for (let i = 0; i < positions.length; i++) {
        await job.updateProgress(Math.round((i / Math.max(1, positions.length)) * 80));
        try {
          allEvals[i] = await evaluatePosition(
            engine,
            positions[i].fen,
            config.analysisDepth,
            config.multiPv,
            STOCKFISH_SCAN_MOVETIME_MS
          );
        } catch (err) {
          console.warn(
            `[worker] eval[${i}] failed:`,
            err instanceof Error ? err.message : String(err)
          );
        }
      }

      // Preserve user SRS/FSRS progress if this game is being re-analyzed
      const preservedProgress = await snapshotPuzzleProgressForGame(gameId, userId);
      await deletePuzzlesForGame(gameId, userId);

      const storedAnnotations: StoredMoveAnnotation[] = [];
      const whiteCounts = emptyCounts();
      const blackCounts = emptyCounts();
      let whiteAccSum = 0;
      let whiteAccMoves = 0;
      let blackAccSum = 0;
      let blackAccMoves = 0;

      for (let i = 0; i < moveCount; i++) {
        const pos = positions[i];
        const nextPos = positions[i + 1];
        const evalBefore = allEvals[i];
        const evalAfter = allEvals[i + 1];

        if (!evalBefore || !evalAfter || !pos.movePlayed || !nextPos) continue;

        const prevScoreWhite = pos.turn === "w" ? evalBefore.best.score : -evalBefore.best.score;
        const turnAfter = pos.turn === "w" ? "b" : "w";
        const currentScoreWhite = turnAfter === "w" ? evalAfter.best.score : -evalAfter.best.score;
        const secondScoreWhite = evalBefore.second
          ? pos.turn === "w"
            ? evalBefore.second.score
            : -evalBefore.second.score
          : undefined;

        const uciMove = pos.movePlayed;
        const legalMoveCount = countLegalMoves(pos.fen);

        const reviewedClass =
          classifyReviewedMove({
            parentFen: pos.fen,
            currentFen: nextPos.fen,
            playedUci: uciMove,
            previous: {
              fen: pos.fen,
              score: prevScoreWhite,
              depth: config.analysisDepth,
              topMove: evalBefore.best.move,
              secondScore: secondScoreWhite,
            },
            current: {
              fen: nextPos.fen,
              score: currentScoreWhite,
              depth: config.analysisDepth,
              topMove: evalAfter.best.move,
            },
          }) ?? "good";

        const moveAcc = Math.max(
          0,
          Math.min(100, getMoveAccuracyFromScores(prevScoreWhite, currentScoreWhite, pos.turn))
        );

        const clsKey = reviewedClass as keyof GameClassificationCounts;
        if (pos.turn === "w") {
          if (clsKey in whiteCounts) whiteCounts[clsKey]++;
          whiteAccSum += moveAcc;
          whiteAccMoves++;
        } else {
          if (clsKey in blackCounts) blackCounts[clsKey]++;
          blackAccSum += moveAcc;
          blackAccMoves++;
        }

        storedAnnotations.push({
          ply: i + 1,
          san: pos.san,
          uci: uciMove,
          turn: pos.turn,
          scoreWhite: currentScoreWhite,
          bestUci: evalBefore.best.move || undefined,
          bestSan: evalBefore.best.move ? uciToSanSafe(pos.fen, evalBefore.best.move) : undefined,
          secondScoreWhite,
          classification: reviewedClass as MoveClassification,
          accuracy: Math.round(moveAcc * 10) / 10,
        });

        if (legalMoveCount <= 1) continue;
        if (pos.turn !== playerTurn) continue;

        const isStrictScanCandidate = isPuzzleCandidate({
          evalBefore,
          evalAfter,
          minEvalDrop: config.minEvalDrop,
          minSolutionGap: config.minSolutionGap,
          minWinChance: PUZZLE_MIN_WIN_CHANCE,
          legalMoveCount,
        });
        const isPracticeScanCandidate = isPracticeCandidate({
          evalBefore,
          evalAfter,
          minEvalDrop: PUZZLE_PRACTICE_MIN_EVAL_DROP_CP,
          minSolutionGap: PUZZLE_PRACTICE_MIN_SOLUTION_GAP_CP,
          minWinChanceLoss: PUZZLE_PRACTICE_MIN_WIN_CHANCE_LOSS,
          legalMoveCount,
        });

        if (!isStrictScanCandidate && !isPracticeScanCandidate) continue;

        let solutionMove = "";
        let solutionSan = "";
        let solutionLineSan: string[] = [];
        let solutionLineUci: string[] = [];
        let validatedBefore: EvalResult;
        let validatedAfter: EvalResult;
        let validatedLegalMoveCount = legalMoveCount;
        let trainingKind: PuzzleTrainingKind | null = null;

        try {
          const deepValidation = await revalidateCandidateEvals(
            engine,
            pos.fen,
            pos.movePlayed,
            config.analysisDepth,
            config.multiPv
          );
          if (!deepValidation) continue;
          validatedBefore = deepValidation.evalBefore;
          validatedAfter = deepValidation.evalAfter;
          validatedLegalMoveCount = deepValidation.legalMoveCount;

          const strictDeepCandidate = isPuzzleCandidate({
            evalBefore: validatedBefore,
            evalAfter: validatedAfter,
            minEvalDrop: config.minEvalDrop,
            minSolutionGap: config.minSolutionGap,
            minWinChance: PUZZLE_MIN_WIN_CHANCE,
            legalMoveCount: validatedLegalMoveCount,
          });

          if (strictDeepCandidate) {
            const validPvLine = await validatePuzzleLine(
              engine,
              pos.fen,
              validatedBefore.best.pv,
              config.analysisDepth,
              config.minSolutionGap,
              Math.max(3, config.multiPv),
              validatedBefore
            );

            const solvedMove = validPvLine[0];
            if (solvedMove && pos.movePlayed && !movesEquivalent(solvedMove, pos.movePlayed)) {
              solutionMove = solvedMove;
              solutionLineUci = validPvLine;
              solutionSan = uciToSan(pos.fen, solvedMove);
              solutionLineSan = pvToSan(pos.fen, validPvLine);
              trainingKind = "strict";
            }
          }

          if (!trainingKind) {
            const practiceDeepCandidate = isPracticeCandidate({
              evalBefore: validatedBefore,
              evalAfter: validatedAfter,
              minEvalDrop: PUZZLE_PRACTICE_MIN_EVAL_DROP_CP,
              minSolutionGap: PUZZLE_PRACTICE_MIN_SOLUTION_GAP_CP,
              minWinChanceLoss: PUZZLE_PRACTICE_MIN_WIN_CHANCE_LOSS,
              legalMoveCount: validatedLegalMoveCount,
            });

            const practiceMove = validatedBefore.best.move;
            if (
              practiceDeepCandidate &&
              practiceMove &&
              pos.movePlayed &&
              !movesEquivalent(practiceMove, pos.movePlayed)
            ) {
              solutionMove = practiceMove;
              solutionLineUci = [practiceMove];
              solutionSan = uciToSan(pos.fen, practiceMove);
              solutionLineSan = [solutionSan];
              trainingKind = "practice";
            }
          }

          if (!trainingKind) continue;
        } catch (err) {
          console.warn(
            `[worker] validation failed at ply ${i + 1}:`,
            err instanceof Error ? err.message : err
          );
          continue;
        }

        const phase = detectPhase(pos.fen, pos.moveNumber);
        const validatedPlayedScore = getPlayedScoreCp(validatedAfter);
        const evalDrop = Math.max(0, Math.round(validatedBefore.best.score - validatedPlayedScore));

        const motifs = detectPuzzleMotifs({
          fen: pos.fen,
          solutionMove,
          solutionLineUci,
          evalBefore: Math.round(validatedBefore.best.score),
          evalSecondBest: validatedBefore.second?.score ?? null,
          phase,
        });

        const progressKey = `${pos.fen}|${pos.movePlayed}|${solutionMove}`;
        const prevProgress = preservedProgress.get(progressKey);

        const puzzle: Omit<Puzzle, "id" | "created_at"> = {
          game_id: gameId,
          user_id: userId,
          fen: pos.fen,
          blunder_move: pos.movePlayed,
          solution_move: solutionMove,
          solution_san: solutionSan,
          solution_line_uci: solutionLineUci,
          solution_line_san: solutionLineSan,
          is_brilliant: motifs.includes("sacrifice") && evalDrop >= 200,
          training_kind: trainingKind,
          eval_before: Math.round(validatedBefore.best.score),
          eval_after: Math.round(validatedPlayedScore),
          eval_best: validatedBefore.best.score,
          eval_second_best: validatedBefore.second?.score ?? null,
          eval_drop: evalDrop,
          move_number: pos.moveNumber,
          player_color: playerColor,
          phase,
          opening_eco: detectedOpening?.eco ?? null,
          opening_name: detectedOpening?.name ?? null,
          motifs,
          status: "pending",
          times_seen: prevProgress?.times_seen ?? 0,
          times_correct: prevProgress?.times_correct ?? 0,
          srs_due_at: prevProgress?.srs_due_at ?? null,
          srs_ease: prevProgress?.srs_ease ?? 2.5,
          last_reviewed_at: prevProgress?.last_reviewed_at ?? null,
          fsrs_state: prevProgress?.fsrs_state,
          fsrs_stability: prevProgress?.fsrs_stability,
          fsrs_difficulty: prevProgress?.fsrs_difficulty,
          fsrs_elapsed_days: prevProgress?.fsrs_elapsed_days,
          fsrs_scheduled_days: prevProgress?.fsrs_scheduled_days,
          fsrs_reps: prevProgress?.fsrs_reps,
          fsrs_lapses: prevProgress?.fsrs_lapses,
          fsrs_learning_steps: prevProgress?.fsrs_learning_steps,
        };

        puzzlesFound++;

        try {
          await insertPuzzle(puzzle);
          puzzlesValidated++;
        } catch (insertErr) {
          console.error(`[worker] Puzzle insert failed at ply ${i + 1}:`, insertErr);
        }
      }

      const whiteAccuracy =
        whiteAccMoves > 0 ? Math.round((whiteAccSum / whiteAccMoves) * 10) / 10 : null;
      const blackAccuracy =
        blackAccMoves > 0 ? Math.round((blackAccSum / blackAccMoves) * 10) / 10 : null;

      const summary: GameAnalysisSummary = {
        whiteAccuracy: whiteAccuracy ?? 0,
        blackAccuracy: blackAccuracy ?? 0,
        whiteCounts,
        blackCounts,
        totalMoves: moveCount,
      };

      await saveGameAnalysis({
        gameId,
        openingEco: detectedOpening?.eco ?? null,
        openingName: detectedOpening?.name ?? null,
        whiteAccuracy,
        blackAccuracy,
        analysisSummary: summary,
        annotations: storedAnnotations,
      });

      await setGameStatus(gameId, "analyzed");
      await job.updateProgress(100);

      return { gameId, puzzlesFound, puzzlesValidated };
    } catch (err) {
      await setGameStatus(gameId, "failed");
      throw err;
    } finally {
      engine?.terminate?.();
      engine = null;
    }
  },
  {
    connection: redisConnection,
    concurrency: WORKER_CONCURRENCY,
    lockDuration: 10 * 60 * 1000,
    maxStalledCount: 3,
  }
);

worker.on("completed", (job, result: AnalyzeGameJobResult) => {
  console.log(
    `[worker] ✓ Job ${job.id} | game ${result.gameId} | ${result.puzzlesFound} found / ${result.puzzlesValidated} stored`
  );
});

worker.on("failed", (job, err) => {
  if (job?.data?.gameId) void setGameStatus(job.data.gameId, "failed");
  console.error(`[worker] ✗ Job ${job?.id} failed:`, err.message);
});

worker.on("error", (err) => {
  console.error("[worker] Redis/BullMQ error:", err.message);
});

startAutoSync();

console.log(
  `[worker] Started — queue="${ANALYZE_QUEUE_NAME}" concurrency=${WORKER_CONCURRENCY} threads=${STOCKFISH_THREADS} hash=${STOCKFISH_HASH_MB}MB`
);
