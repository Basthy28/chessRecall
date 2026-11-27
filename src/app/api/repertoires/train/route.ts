import { getUserFromRequest } from "@/lib/supabase";
import {
  applyRepertoireNodeFsrsRating,
  listRepertoireLineDrills,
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
  const drill = url.searchParams.get("drill") ?? "card";
  const limit = Math.max(1, Math.min(100, Number(url.searchParams.get("limit") ?? "25") || 25));

  if (drill === "line" || drill === "sparring") {
    const lines = await listRepertoireLineDrills({
      userId: sessionUser.id,
      repertoireId: repertoireId || undefined,
      mode,
      limit: Math.min(limit, 30),
      shuffle: drill === "sparring",
    });
    return Response.json({ lines });
  }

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

  if (Array.isArray(raw.results)) {
    const items = raw.results.slice(0, 60);
    let updated = 0;
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const r = item as Record<string, unknown>;
      const nId = typeof r.nodeId === "string" ? r.nodeId : "";
      const c = r.choice;
      if (!nId || (c !== "again" && c !== "hard" && c !== "good" && c !== "easy")) continue;
      const m = typeof r.mistakes === "number" ? Math.max(0, Math.floor(r.mistakes)) : 0;
      const rev = r.revealed === true;
      const ok = await applyRepertoireNodeFsrsRating(sessionUser.id, nId, c as FsrsRatingChoice, {
        mistakes: m,
        revealed: rev,
      });
      if (ok) updated++;
    }
    if (items.length > 0 && updated === 0) {
      return Response.json({ ok: false, updated: 0 }, { status: 404 });
    }
    return Response.json({ ok: true, updated });
  }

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

  if (!ok) {
    return Response.json({ ok: false, error: "Repertoire node not found" }, { status: 404 });
  }
  return Response.json({ ok: true });
}
