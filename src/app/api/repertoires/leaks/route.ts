import { getUserFromRequest } from "@/lib/supabase";
import { detectOpeningLeaksForUser } from "@/lib/repertoireDb";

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

  const leaks = await detectOpeningLeaksForUser(sessionUser.id, viewers, 25);
  return Response.json({ leaks });
}
