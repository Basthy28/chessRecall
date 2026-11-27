import { getUserFromRequest } from "@/lib/supabase";
import {
  createRepertoire,
  generateRepertoireFromUserGames,
  importFlatMovesIntoRepertoire,
  listRepertoiresForUser,
} from "@/lib/repertoireDb";
import { CURATED_OPENINGS } from "@/lib/curatedOpenings";
import { flattenPgnTree, parsePgnTree } from "@/lib/pgnParser";

function extractLichessStudyId(input: string): string | null {
  const trimmed = input.trim();
  const urlMatch = trimmed.match(/lichess\.org\/study\/([A-Za-z0-9]{8})/i);
  if (urlMatch) return urlMatch[1];
  if (/^[A-Za-z0-9]{8}$/.test(trimmed)) return trimmed;
  return null;
}

export async function GET(request: Request): Promise<Response> {
  const sessionUser = await getUserFromRequest(request);
  if (!sessionUser) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const repertoires = await listRepertoiresForUser(sessionUser.id);
  const curated = CURATED_OPENINGS.map(({ pgn: _pgn, ...rest }) => {
    void _pgn;
    return rest;
  });

  return Response.json({ repertoires, curated });
}

export async function POST(request: Request): Promise<Response> {
  const sessionUser = await getUserFromRequest(request);
  if (!sessionUser) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const raw = body as Record<string, unknown>;

  if (raw.fromMyGames === true) {
    const color: "white" | "black" = raw.color === "black" ? "black" : "white";
    const name = typeof raw.name === "string" ? raw.name.trim() : undefined;
    const viewers = Array.isArray(raw.viewers)
      ? raw.viewers.map((v) => String(v).trim().toLowerCase()).filter(Boolean)
      : [];
    const result = await generateRepertoireFromUserGames({
      userId: sessionUser.id,
      color,
      viewerUsernames: viewers,
      name,
    });
    return Response.json(result);
  }

  const curatedSlug = typeof raw.curatedSlug === "string" ? raw.curatedSlug.trim() : "";
  const lichessStudy = typeof raw.lichessStudy === "string" ? raw.lichessStudy.trim() : "";
  let pgn = typeof raw.pgn === "string" ? raw.pgn.trim() : "";
  let name = typeof raw.name === "string" ? raw.name.trim() : "";
  let color: "white" | "black" = raw.color === "black" ? "black" : "white";
  let description = typeof raw.description === "string" ? raw.description.trim() : "";
  let source: "custom" | "pgn" | "lichess-study" | "curated" = "custom";

  if (curatedSlug) {
    const template = CURATED_OPENINGS.find((c) => c.slug === curatedSlug);
    if (!template) {
      return Response.json({ error: "Curated opening not found" }, { status: 404 });
    }
    name = name || template.name;
    color = template.color;
    description = description || template.description;
    pgn = template.pgn;
    source = "curated";
  } else if (lichessStudy) {
    const studyId = extractLichessStudyId(lichessStudy);
    if (!studyId) {
      return Response.json({ error: "Invalid Lichess Study URL or ID" }, { status: 400 });
    }
    try {
      const res = await fetch(`https://lichess.org/api/study/${studyId}.pgn`, {
        headers: { Accept: "application/x-chess-pgn" },
      });
      if (!res.ok) {
        return Response.json(
          { error: `Failed to fetch Lichess Study (${res.status})` },
          { status: 400 }
        );
      }
      pgn = await res.text();
      source = "lichess-study";
      if (!name) name = `Lichess Study (${studyId})`;
    } catch {
      return Response.json({ error: "Network error fetching Lichess Study" }, { status: 502 });
    }
  } else if (pgn) {
    source = "pgn";
  }

  if (!name) {
    return Response.json({ error: "Repertoire name is required" }, { status: 400 });
  }

  const repertoire = await createRepertoire({
    userId: sessionUser.id,
    name,
    color,
    description,
    source,
  });

  let importedMoves = 0;
  if (pgn) {
    let parsedGames;
    try {
      parsedGames = parsePgnTree(pgn);
    } catch (err) {
      return Response.json(
        { error: err instanceof Error ? err.message : "Invalid PGN" },
        { status: 400 }
      );
    }
    const flatAll = parsedGames.flatMap((g) => flattenPgnTree(g.root, color));
    if (flatAll.length > 0) {
      importedMoves = await importFlatMovesIntoRepertoire({
        repertoireId: repertoire.id,
        userId: sessionUser.id,
        moves: flatAll,
      });
    }
  }

  return Response.json({ repertoire, importedMoves });
}
