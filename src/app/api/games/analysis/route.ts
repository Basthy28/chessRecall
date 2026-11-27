import { saveGameAnalysis } from "@/lib/localDb";
import { getUserFromRequest } from "@/lib/supabase";
import type { GameAnalysisSummary, StoredMoveAnnotation } from "@/types";

export async function POST(request: Request): Promise<Response> {
  const sessionUser = await getUserFromRequest(request);
  if (!sessionUser) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const raw = body as Record<string, unknown>;
  const gameId = typeof raw.gameId === "string" ? raw.gameId : "";
  if (!gameId) {
    return Response.json({ error: "Missing gameId" }, { status: 400 });
  }

  await saveGameAnalysis({
    gameId,
    userId: sessionUser.id,
    openingEco: typeof raw.openingEco === "string" ? raw.openingEco : null,
    openingName: typeof raw.openingName === "string" ? raw.openingName : null,
    whiteAccuracy: typeof raw.whiteAccuracy === "number" ? raw.whiteAccuracy : null,
    blackAccuracy: typeof raw.blackAccuracy === "number" ? raw.blackAccuracy : null,
    analysisSummary: (raw.analysisSummary as GameAnalysisSummary | null) ?? null,
    annotations: Array.isArray(raw.annotations) ? (raw.annotations as StoredMoveAnnotation[]) : null,
  });

  return Response.json({ ok: true });
}
