import { getUserFromRequest } from "@/lib/supabase";
import {
  applyRepertoireNodeFsrsRating,
  listRepertoireTrainCards,
  type RepertoireTrainMode,
} from "@/lib/repertoireDb";
import type { FsrsRatingChoice } from "@/types";

export async function GET(request: Request): Promise<Response> {
  const sessionUser = await getUserFromRequest(request);
  if (!sessionUser) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  const repertoireId = url.searchParams.get("repertoireId") ?? undefined;
  const modeRaw = url.searchParams.get("mode") ?? "due";
  const mode: RepertoireTrainMode =
    modeRaw === "new" || modeRaw === "weak" || modeRaw === "all" ? modeRaw : "due";
  const limit = Math.max(1, Math.min(100, Number(url.searchParams.get("limit") ?? "25") || 25));

  const cards = await listRepertoireTrainCards({
    userId: sessionUser.id,
    repertoireId: repertoireId || undefined,
    mode,
    limit,
  });

  return Response.json({ cards });
}

export async function PATCH(request: Request): Promise<Response> {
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
  const nodeId = typeof raw.nodeId === "string" ? raw.nodeId : "";
  const choice = raw.choice;
  const mistakes = typeof raw.mistakes === "number" ? Math.max(0, Math.floor(raw.mistakes)) : 0;
  const revealed = raw.revealed === true;

  if (!nodeId) {
    return Response.json({ error: "Missing nodeId" }, { status: 400 });
  }
  if (choice !== "again" && choice !== "hard" && choice !== "good" && choice !== "easy") {
    return Response.json({ error: "Invalid choice" }, { status: 400 });
  }

  const ok = await applyRepertoireNodeFsrsRating(
    sessionUser.id,
    nodeId,
    choice as FsrsRatingChoice,
    { mistakes, revealed }
  );

  return Response.json({ ok });
}
