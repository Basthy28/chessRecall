import { getUserFromRequest } from "@/lib/supabase";
import { getInsightsForUser, listRepertoiresForUser } from "@/lib/repertoireDb";
import { listGamesPage } from "@/lib/localDb";
import type { TimeControlCategory } from "@/types";

export async function GET(request: Request): Promise<Response> {
  const sessionUser = await getUserFromRequest(request);
  if (!sessionUser) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  const viewers = (url.searchParams.get("viewers") ?? "")
    .split(",")
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);
  const tcRaw = url.searchParams.get("timeControl") ?? "all";
  const timeControl: TimeControlCategory =
    tcRaw === "bullet" || tcRaw === "blitz" || tcRaw === "rapid" ? tcRaw : "all";

  const [insights, repertoires, recentGames] = await Promise.all([
    getInsightsForUser(sessionUser.id, viewers, timeControl),
    listRepertoiresForUser(sessionUser.id),
    listGamesPage({
      userId: sessionUser.id,
      platform: "all",
      cursorPlayedAt: null,
      limit: 6,
      viewerUsernames: viewers,
    }),
  ]);

  return Response.json({ insights, repertoires, recentGames });
}
