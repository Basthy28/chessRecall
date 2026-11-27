import { Chess } from "chess.js";
import { getUserFromRequest } from "@/lib/supabase";
import {
  addRepertoireMove,
  deleteRepertoire,
  deleteRepertoireNodeSubtree,
  getRepertoireById,
  getRepertoireNodes,
  importFlatMovesIntoRepertoire,
  updateRepertoireNodeComment,
} from "@/lib/repertoireDb";
import { flattenPgnTree, parsePgnTree } from "@/lib/pgnParser";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
): Promise<Response> {
  const sessionUser = await getUserFromRequest(request);
  if (!sessionUser) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await context.params;
  const repertoire = await getRepertoireById(id, sessionUser.id);
  if (!repertoire) {
    return Response.json({ error: "Repertoire not found" }, { status: 404 });
  }

  const nodes = await getRepertoireNodes(id, sessionUser.id);
  return Response.json({ repertoire, nodes });
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
): Promise<Response> {
  const sessionUser = await getUserFromRequest(request);
  if (!sessionUser) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await context.params;
  const repertoire = await getRepertoireById(id, sessionUser.id);
  if (!repertoire) {
    return Response.json({ error: "Repertoire not found" }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const raw = body as Record<string, unknown>;

  // Option A: bulk PGN import into this repertoire
  if (typeof raw.pgn === "string" && raw.pgn.trim()) {
    let parsedGames;
    try {
      parsedGames = parsePgnTree(raw.pgn);
    } catch (err) {
      return Response.json(
        { error: err instanceof Error ? err.message : "Invalid PGN" },
        { status: 400 }
      );
    }
    const flatAll = parsedGames.flatMap((g) => flattenPgnTree(g.root, repertoire.color));
    const inserted = await importFlatMovesIntoRepertoire({
      repertoireId: id,
      userId: sessionUser.id,
      moves: flatAll,
    });
    const nodes = await getRepertoireNodes(id, sessionUser.id);
    return Response.json({ inserted, nodes });
  }

  // Option B: add a single move from parentFen
  const parentId = typeof raw.parentId === "string" ? raw.parentId : null;
  const parentFen =
    typeof raw.parentFen === "string" && raw.parentFen.trim()
      ? raw.parentFen.trim()
      : new Chess().fen();
  const moveUci = typeof raw.moveUci === "string" ? raw.moveUci.trim() : "";
  const ply = typeof raw.ply === "number" ? Math.max(1, Math.floor(raw.ply)) : 1;
  const comment = typeof raw.comment === "string" ? raw.comment : "";

  if (!moveUci || moveUci.length < 4) {
    return Response.json({ error: "Missing moveUci" }, { status: 400 });
  }

  try {
    const chess = new Chess(parentFen);
    const turnColor = chess.turn() === "w" ? "white" : "black";
    const mv = chess.move({
      from: moveUci.slice(0, 2),
      to: moveUci.slice(2, 4),
      promotion: moveUci.length > 4 ? moveUci[4] : undefined,
    });
    if (!mv) {
      return Response.json({ error: "Illegal move" }, { status: 422 });
    }

    const node = await addRepertoireMove({
      repertoireId: id,
      userId: sessionUser.id,
      parentId,
      parentFen,
      moveUci: `${mv.from}${mv.to}${mv.promotion ?? ""}`,
      moveSan: mv.san,
      fen: chess.fen(),
      ply,
      isUserMove: turnColor === repertoire.color,
      comment,
    });
    return Response.json({ node });
  } catch {
    return Response.json({ error: "Failed to add move" }, { status: 422 });
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
): Promise<Response> {
  const sessionUser = await getUserFromRequest(request);
  if (!sessionUser) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await context.params;
  const repertoire = await getRepertoireById(id, sessionUser.id);
  if (!repertoire) {
    return Response.json({ error: "Repertoire not found" }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const raw = body as Record<string, unknown>;
  const nodeId = typeof raw.nodeId === "string" ? raw.nodeId : "";
  const comment = typeof raw.comment === "string" ? raw.comment : "";
  if (!nodeId) {
    return Response.json({ error: "Missing nodeId" }, { status: 400 });
  }

  const ok = await updateRepertoireNodeComment(nodeId, id, sessionUser.id, comment);
  return Response.json({ ok });
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
): Promise<Response> {
  const sessionUser = await getUserFromRequest(request);
  if (!sessionUser) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await context.params;
  const url = new URL(request.url);
  const nodeId = url.searchParams.get("nodeId");

  if (nodeId) {
    const deleted = await deleteRepertoireNodeSubtree(nodeId, id, sessionUser.id);
    return Response.json({ deleted });
  }

  const ok = await deleteRepertoire(id, sessionUser.id);
  if (!ok) {
    return Response.json({ error: "Repertoire not found" }, { status: 404 });
  }
  return Response.json({ deleted: true });
}
