/**
 * lichess.ts — Lichess API client
 */
import type { Game, GameResult, LichessGame } from "@/types";

const LICHESS_BASE_URL = "https://lichess.org";

function isNonBulletGame(game: LichessGame): boolean {
  const speed = (game.speed ?? "").toLowerCase();
  const perf = (game.perf ?? "").toLowerCase();
  return speed !== "bullet" && perf !== "bullet";
}

export async function fetchUserGames(
  username: string,
  maxGames: number = 100
): Promise<LichessGame[]> {
  const params = new URLSearchParams({
    max: String(maxGames),
    moves: "true",
    tags: "true",
    clocks: "true",
    evals: "false",
    opening: "true",
    pgnInJson: "true",
  });

  const url = `${LICHESS_BASE_URL}/api/games/user/${encodeURIComponent(username)}?${params}`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45_000);

  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Accept: "application/x-ndjson" },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }

  if (response.status === 404) {
    const err = new Error("Lichess user not found") as Error & { status: number };
    err.status = 404;
    throw err;
  }

  if (response.status === 429) {
    const err = new Error("Lichess rate limit hit, try again later") as Error & { status: number };
    err.status = 429;
    throw err;
  }

  if (!response.ok) {
    const err = new Error(`Lichess API error: ${response.status} ${response.statusText}`) as Error & { status: number };
    err.status = response.status;
    throw err;
  }

  const text = await response.text();

  const games: LichessGame[] = text
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as LichessGame)
    .filter(isNonBulletGame);

  return games;
}

export function convertLichessGameToDbGame(
  lichessGame: LichessGame,
  userId: string,
  viewerUsername?: string
): Omit<Game, "id" | "created_at"> {
  const result = deriveResult(lichessGame, viewerUsername);
  const timeControl = deriveTimeControl(lichessGame);

  return {
    user_id: userId,
    lichess_game_id: lichessGame.id,
    pgn: lichessGame.pgn ?? "",
    white_username: lichessGame.players.white.user?.name ?? "anonymous",
    black_username: lichessGame.players.black.user?.name ?? "anonymous",
    white_rating: lichessGame.players.white.rating ?? null,
    black_rating: lichessGame.players.black.rating ?? null,
    result,
    played_at: new Date(lichessGame.createdAt).toISOString(),
    time_control: timeControl,
    status: "pending",
  };
}

function deriveResult(game: LichessGame, viewerUsername?: string): GameResult {
  if (!game.winner) return "draw";
  const normalizedViewer = viewerUsername?.trim().toLowerCase();
  if (normalizedViewer) {
    const whiteName = (game.players.white.user?.name ?? "").toLowerCase();
    const blackName = (game.players.black.user?.name ?? "").toLowerCase();
    if (blackName === normalizedViewer) {
      return game.winner === "black" ? "win" : "loss";
    }
    if (whiteName === normalizedViewer) {
      return game.winner === "white" ? "win" : "loss";
    }
  }
  return game.winner === "white" ? "win" : "loss";
}

function deriveTimeControl(game: LichessGame): string {
  if (game.clock) {
    return `${game.clock.initial}+${game.clock.increment}`;
  }
  return game.speed ?? game.perf ?? "unknown";
}
