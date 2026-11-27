import { getUserFromRequest } from "@/lib/supabase";
import { listOpeningMistakesForUser } from "@/lib/repertoireDb";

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
  const colorParam = url.searchParams.get("color") ?? "all";
  const color: "white" | "black" | "all" =
    colorParam === "white" || colorParam === "black" ? colorParam : "all";
  const opening = url.searchParams.get("opening") ?? "all";
  const sort = url.searchParams.get("sort") === "recent" ? "recent" : "severity";

  const data = await listOpeningMistakesForUser(sessionUser.id, viewers, {
    color,
    opening,
    sort,
    limit: 60,
  });
  return Response.json(data);
}
