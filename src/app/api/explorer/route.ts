import { getUserFromRequest } from "@/lib/supabase";
import { lookupOpening } from "@/lib/ecoBook";
import { queryUserGamesExplorer } from "@/lib/repertoireDb";
import type { ExplorerMoveStat, ExplorerResponse } from "@/types";

const explorerCache = new Map<
  string,
  { expiresAt: number; payload: ExplorerResponse["lichess"] }
>();

export async function GET(request: Request): Promise<Response> {
  const sessionUser = await getUserFromRequest(request);
  if (!sessionUser) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  const fen = (
    url.searchParams.get("fen") ??
    "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
  ).trim();
  const db = url.searchParams.get("db") === "masters" ? "masters" : "lichess";
  const ratings = url.searchParams.get("ratings") ?? "1200,1400,1600,1800,2000";
  const viewers = (url.searchParams.get("viewers") ?? "")
    .split(",")
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);

  const opening = lookupOpening(fen);

  const userGamesPromise = queryUserGamesExplorer(sessionUser.id, fen, viewers);

  const cacheKey = `${db}|${ratings}|${fen}`;
  const cached = explorerCache.get(cacheKey);
  let lichessData: ExplorerResponse["lichess"] = {
    white: 0,
    draws: 0,
    black: 0,
    moves: [],
  };

  if (cached && cached.expiresAt > Date.now()) {
    lichessData = cached.payload;
  } else {
    try {
      const endpoint =
        db === "masters"
          ? `https://explorer.lichess.ovh/masters?fen=${encodeURIComponent(fen)}&topGames=0`
          : `https://explorer.lichess.ovh/lichess?variant=standard&speeds=blitz,rapid,classical&ratings=${encodeURIComponent(
              ratings
            )}&fen=${encodeURIComponent(fen)}&topGames=0&recentGames=0`;

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      try {
        const res = await fetch(endpoint, {
          headers: { Accept: "application/json" },
          signal: controller.signal,
        });
        if (res.ok) {
          const json = (await res.json()) as {
            white?: number;
            draws?: number;
            black?: number;
            moves?: Array<{
              uci: string;
              san: string;
              white: number;
              draws: number;
              black: number;
              averageRating?: number;
              opening?: { eco: string; name: string } | null;
            }>;
          };
          const moves: ExplorerMoveStat[] = (json.moves ?? []).slice(0, 12).map((m) => ({
            uci: m.uci,
            san: m.san,
            white: m.white ?? 0,
            draws: m.draws ?? 0,
            black: m.black ?? 0,
            total: (m.white ?? 0) + (m.draws ?? 0) + (m.black ?? 0),
            averageRating: m.averageRating,
            opening: m.opening ?? null,
          }));
          lichessData = {
            white: json.white ?? 0,
            draws: json.draws ?? 0,
            black: json.black ?? 0,
            moves,
          };
          const nowMs = Date.now();
          for (const [k, v] of explorerCache) {
            if (v.expiresAt <= nowMs) explorerCache.delete(k);
          }
          while (explorerCache.size >= 500) {
            const oldestKey = explorerCache.keys().next().value;
            if (oldestKey === undefined) break;
            explorerCache.delete(oldestKey);
          }
          explorerCache.set(cacheKey, {
            expiresAt: nowMs + 15 * 60 * 1000,
            payload: lichessData,
          });
        }
      } finally {
        clearTimeout(timeout);
      }
    } catch {
      // Lichess explorer unavailable — gracefully still return userGames + local ECO
    }
  }

  const userGames = await userGamesPromise;
  const response: ExplorerResponse = {
    fen,
    opening,
    lichess: lichessData,
    userGames,
  };
  return Response.json(response);
}
