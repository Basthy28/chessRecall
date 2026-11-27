import {
  countGamesByStatusForPlatform,
  countGamesByUserForPlatform,
  listDistinctOpeningsForUser,
  listGamesPage,
} from "@/lib/localDb";
import { getUserFromRequest } from "@/lib/supabase";
import type { GameResult, GameStatus } from "@/types";

const PAGE_SIZE = 100;
type Platform = "lichess" | "chess.com" | "all";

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
  const userId = sessionUser.id;

  const url = new URL(request.url);
  const platformParam = (url.searchParams.get("platform") ?? "all").toLowerCase();
  const platform: Platform =
    platformParam === "chess.com" || platformParam === "lichess" || platformParam === "all"
      ? (platformParam as Platform)
      : "all";

  const resultParam = (url.searchParams.get("result") ?? "all").toLowerCase();
  const result: GameResult | "all" =
    resultParam === "win" || resultParam === "loss" || resultParam === "draw"
      ? (resultParam as GameResult)
      : "all";

  const statusParam = (url.searchParams.get("status") ?? "all").toLowerCase();
  const status: GameStatus | "all" =
    statusParam === "pending" ||
    statusParam === "processing" ||
    statusParam === "analyzed" ||
    statusParam === "failed"
      ? (statusParam as GameStatus)
      : "all";

  const colorParam = (url.searchParams.get("color") ?? "all").toLowerCase();
  const color: "white" | "black" | "all" =
    colorParam === "white" || colorParam === "black" ? colorParam : "all";

  const opening = (url.searchParams.get("opening") ?? "all").trim();
  const viewerUsernames = (url.searchParams.get("viewers") ?? "")
    .split(",")
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);

  const cursorPlayedAt = url.searchParams.get("cursor") ?? null;
  const searchQuery = (url.searchParams.get("q") ?? "").trim();

  const filters = { result, status, color, opening, viewerUsernames };

  const [gamesRows, totalCount, statusCounts, openings] = await Promise.all([
    listGamesPage({
      userId,
      platform,
      cursorPlayedAt,
      limit: PAGE_SIZE,
      searchQuery,
      ...filters,
    }),
    countGamesByUserForPlatform(userId, platform, searchQuery, filters),
    countGamesByStatusForPlatform(userId, platform, searchQuery, filters),
    listDistinctOpeningsForUser(userId),
  ]);

  const games = gamesRows.map((g) => ({
    id: g.id,
    lichess_game_id: g.lichess_game_id,
    white_username: g.white_username,
    black_username: g.black_username,
    white_rating: g.white_rating,
    black_rating: g.black_rating,
    played_at: g.played_at,
    time_control: g.time_control,
    result: g.result,
    status: g.status,
    opening_eco: g.opening_eco ?? null,
    opening_name: g.opening_name ?? null,
    white_accuracy: g.white_accuracy ?? null,
    black_accuracy: g.black_accuracy ?? null,
    analysis_summary: g.analysis_summary ?? null,
  }));

  const nextCursor =
    games.length === PAGE_SIZE
      ? `${games[games.length - 1].played_at}|${games[games.length - 1].id}`
      : null;

  return Response.json({
    games,
    stats: {
      total: totalCount ?? 0,
      ...statusCounts,
    },
    openings,
    platform,
    nextCursor,
    q: searchQuery,
  });
}
