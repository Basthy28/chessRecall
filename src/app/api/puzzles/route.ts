import {
  applyPuzzleSrsRating,
  createCustomPuzzleFromGame,
  getGameByIdForUser,
  getPuzzleProgressStatsForUser,
  listDistinctPuzzleOpeningsForUser,
  listDuePuzzlesForUser,
  resetPuzzleSrsForUser,
} from "@/lib/localDb";
import { detectOpeningFromPositions } from "@/lib/ecoBook";
import { detectPuzzleMotifs } from "@/lib/motifs";
import { getUserFromRequest } from "@/lib/supabase";
import { Chess } from "chess.js";
import type {
  FsrsRatingChoice,
  PuzzlePhase,
  PuzzleTrainingKind,
  PuzzleTrainingMode,
} from "@/types";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

function parseLimit(request: Request): number {
  const url = new URL(request.url);
  const raw = Number(url.searchParams.get("limit") ?? DEFAULT_LIMIT);
  if (!Number.isFinite(raw)) return DEFAULT_LIMIT;
  return Math.max(1, Math.min(Math.floor(raw), MAX_LIMIT));
}

function parseMode(request: Request): PuzzleTrainingMode {
  const url = new URL(request.url);
  const raw = url.searchParams.get("mode");
  if (raw === "review" || raw === "new" || raw === "weak" || raw === "mixed") {
    return raw;
  }
  return "mixed";
}

export async function GET(request: Request): Promise<Response> {
  let sessionUser;
  try {
    sessionUser = await getUserFromRequest(request);
  } catch {
    return Response.json({ error: "Auth service unavailable" }, { status: 500 });
  }
  if (!sessionUser) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const url = new URL(request.url);
    const phaseParam = url.searchParams.get("phase") ?? "all";
    const phase: PuzzlePhase | "all" =
      phaseParam === "opening" || phaseParam === "middlegame" || phaseParam === "endgame"
        ? phaseParam
        : "all";
    const colorParam = url.searchParams.get("color") ?? "all";
    const color: "white" | "black" | "all" =
      colorParam === "white" || colorParam === "black" ? colorParam : "all";
    const kindParam = url.searchParams.get("kind") ?? "all";
    const trainingKind: PuzzleTrainingKind | "all" =
      kindParam === "strict" || kindParam === "practice" ? kindParam : "all";
    const motif = url.searchParams.get("motif") ?? "all";
    const opening = url.searchParams.get("opening") ?? "all";
    const minDrop = Number(url.searchParams.get("minDrop") ?? "0") || 0;

    const now = new Date().toISOString();
    const [puzzles, stats, openings] = await Promise.all([
      listDuePuzzlesForUser(sessionUser.id, parseLimit(request), now, parseMode(request), {
        phase,
        color,
        trainingKind,
        motif,
        opening,
        minDrop,
      }),
      getPuzzleProgressStatsForUser(sessionUser.id, now),
      listDistinctPuzzleOpeningsForUser(sessionUser.id),
    ]);
    return Response.json({ puzzles, stats, openings });
  } catch (error) {
    console.error("[api/puzzles] GET failed", error);
    return Response.json({ error: "Failed to load puzzles" }, { status: 500 });
  }
}

export async function POST(request: Request): Promise<Response> {
  const sessionUser = await getUserFromRequest(request);
  if (!sessionUser) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const raw = body as Record<string, unknown>;
  const gameId = typeof raw.gameId === "string" ? raw.gameId : "";
  const expectedColor =
    raw.expectedColor === "white" || raw.expectedColor === "black" ? raw.expectedColor : null;
  const fen = typeof raw.fen === "string" ? raw.fen.trim() : "";
  const blunderMove = typeof raw.blunderMove === "string" ? raw.blunderMove.trim() : "";
  const solutionMove = typeof raw.solutionMove === "string" ? raw.solutionMove.trim() : "";
  const evalBefore = typeof raw.evalBefore === "number" ? Math.round(raw.evalBefore) : 0;
  const evalAfter = typeof raw.evalAfter === "number" ? Math.round(raw.evalAfter) : 0;
  const moveNumber = typeof raw.moveNumber === "number" ? Math.max(1, Math.round(raw.moveNumber)) : 1;

  if (!gameId || !fen || !solutionMove) {
    return Response.json({ error: "Missing required fields" }, { status: 400 });
  }

  const ownedGame = await getGameByIdForUser(gameId, sessionUser.id);
  if (!ownedGame) {
    return Response.json({ error: "Game not found" }, { status: 404 });
  }

  try {
    const chess = new Chess(fen);
    const playerColor: "white" | "black" = chess.turn() === "w" ? "white" : "black";
    if (expectedColor && playerColor !== expectedColor) {
      return Response.json(
        { error: "Cannot save an opponent move as a personal puzzle" },
        { status: 400 }
      );
    }
    const mv = chess.move({
      from: solutionMove.slice(0, 2),
      to: solutionMove.slice(2, 4),
      promotion: solutionMove.length > 4 ? solutionMove[4] : undefined,
    });
    if (!mv) {
      return Response.json({ error: "Invalid solution move for FEN" }, { status: 422 });
    }
    const pieceCount = fen
      .split(" ")[0]
      .replace(/[^a-zA-Z]/g, "")
      .replace(/[kK]/g, "").length;
    const phase: PuzzlePhase =
      moveNumber <= 15 ? "opening" : pieceCount <= 7 ? "endgame" : "middlegame";
    const evalBeforeSide = playerColor === "black" ? -evalBefore : evalBefore;
    const evalAfterSide = playerColor === "black" ? -evalAfter : evalAfter;
    const evalDrop = Math.max(50, Math.abs(evalBeforeSide - evalAfterSide));
    const motifs = detectPuzzleMotifs({
      fen,
      solutionMove,
      solutionLineUci: [solutionMove],
      evalBefore: evalBeforeSide,
      phase,
    });
    const opening = detectOpeningFromPositions([fen]);

    const puzzle = await createCustomPuzzleFromGame({
      userId: sessionUser.id,
      gameId,
      fen,
      blunderMove: blunderMove || solutionMove,
      solutionMove,
      solutionSan: mv.san,
      solutionLineUci: [solutionMove],
      solutionLineSan: [mv.san],
      evalBefore: evalBeforeSide,
      evalAfter: evalAfterSide,
      evalBest: evalBeforeSide,
      evalSecondBest: null,
      evalDrop,
      moveNumber,
      playerColor,
      phase,
      openingEco: opening?.eco ?? null,
      openingName: opening?.name ?? null,
      motifs,
    });
    return Response.json({ puzzle });
  } catch {
    return Response.json({ error: "Could not create puzzle" }, { status: 422 });
  }
}

export async function PATCH(request: Request): Promise<Response> {
  let sessionUser;
  try {
    sessionUser = await getUserFromRequest(request);
  } catch {
    return Response.json({ error: "Auth service unavailable" }, { status: 500 });
  }
  if (!sessionUser) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const raw = body as Record<string, unknown>;
  const puzzleId = typeof raw.puzzleId === "string" ? raw.puzzleId : "";
  const choice = raw.choice;
  const revealed = raw.revealed === true;
  const mistakes =
    typeof raw.mistakes === "number" && Number.isFinite(raw.mistakes)
      ? Math.max(0, Math.floor(raw.mistakes))
      : 0;
  const timeSpentMs =
    typeof raw.timeSpentMs === "number" && Number.isFinite(raw.timeSpentMs)
      ? Math.max(0, Math.round(raw.timeSpentMs))
      : undefined;

  if (!puzzleId) {
    return Response.json({ error: "Missing puzzleId" }, { status: 400 });
  }

  if (choice !== "again" && choice !== "hard" && choice !== "good" && choice !== "easy") {
    return Response.json({ error: "Invalid choice" }, { status: 400 });
  }

  const ok = await applyPuzzleSrsRating(
    sessionUser.id,
    puzzleId,
    choice as FsrsRatingChoice,
    { revealed, mistakes, timeSpentMs }
  );
  if (!ok) {
    return Response.json({ error: "Puzzle not found" }, { status: 404 });
  }

  const stats = await getPuzzleProgressStatsForUser(sessionUser.id, new Date().toISOString());
  return Response.json({ ok: true, stats });
}

export async function DELETE(request: Request): Promise<Response> {
  let sessionUser;
  try {
    sessionUser = await getUserFromRequest(request);
  } catch {
    return Response.json({ error: "Auth service unavailable" }, { status: 500 });
  }
  if (!sessionUser) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const count = await resetPuzzleSrsForUser(sessionUser.id);
  const stats = await getPuzzleProgressStatsForUser(sessionUser.id, new Date().toISOString());
  return Response.json({ reset: count, stats });
}
