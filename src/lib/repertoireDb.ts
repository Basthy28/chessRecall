import { Chess } from "chess.js";
import { ensureSchema, getPool } from "@/lib/localDb";
import { lookupOpening } from "@/lib/ecoBook";
import { decodePgn } from "@/lib/pgnCodec";
import {
  choiceToNumericRating,
  computeNextFsrsState,
  previewFsrsIntervals,
} from "@/lib/fsrs";
import {
  buildRepertoireLineDrillsFromNodes,
  evaluateOpeningHabit,
  normalizeFen4,
} from "@/lib/repertoireDrills";
import type {
  ExplorerResponse,
  FsrsRatingChoice,
  GameResult,
  HabitWarning,
  InsightsData,
  OpeningLeak,
  OpeningMistakeItem,
  PuzzlePhase,
  Repertoire,
  RepertoireLineDrill,
  RepertoireNode,
  RepertoireTrainCard,
  TimeControlCategory,
} from "@/types";

export type RepertoireTrainMode = "due" | "new" | "weak" | "all";

function mapRepertoireNode(row: Record<string, unknown>, withPreviews = true): RepertoireNode {
  const fsrsFields = {
    times_seen: Number(row.times_seen ?? 0),
    times_correct: Number(row.times_correct ?? 0),
    srs_due_at: row.srs_due_at ? new Date(String(row.srs_due_at)).toISOString() : null,
    last_reviewed_at: row.last_reviewed_at
      ? new Date(String(row.last_reviewed_at)).toISOString()
      : null,
    fsrs_state: Number(row.fsrs_state ?? 0),
    fsrs_stability: Number(row.fsrs_stability ?? 0),
    fsrs_difficulty: Number(row.fsrs_difficulty ?? 5),
    fsrs_elapsed_days: Number(row.fsrs_elapsed_days ?? 0),
    fsrs_scheduled_days: Number(row.fsrs_scheduled_days ?? 0),
    fsrs_reps: Number(row.fsrs_reps ?? 0),
    fsrs_lapses: Number(row.fsrs_lapses ?? 0),
    fsrs_learning_steps: Number(row.fsrs_learning_steps ?? 0),
  };

  return {
    id: String(row.id),
    repertoire_id: String(row.repertoire_id),
    user_id: String(row.user_id),
    parent_id: row.parent_id ? String(row.parent_id) : null,
    fen: String(row.fen),
    parent_fen: String(row.parent_fen),
    move_uci: String(row.move_uci),
    move_san: String(row.move_san),
    ply: Number(row.ply ?? 0),
    is_user_move: Boolean(row.is_user_move),
    comment: row.comment ? String(row.comment) : "",
    nag: row.nag ? String(row.nag) : null,
    opening_eco: row.opening_eco ? String(row.opening_eco) : null,
    opening_name: row.opening_name ? String(row.opening_name) : null,
    ...fsrsFields,
    fsrs_previews:
      withPreviews && row.is_user_move ? previewFsrsIntervals(fsrsFields) : undefined,
  };
}

export async function listRepertoiresForUser(userId: string): Promise<Repertoire[]> {
  await ensureSchema();
  const pool = getPool();
  const { rows } = await pool.query(
    `SELECT
       r.*,
       count(rn.id)::int AS total_positions,
       count(rn.id) FILTER (WHERE rn.is_user_move = true)::int AS trainable_moves,
       count(rn.id) FILTER (WHERE rn.is_user_move = true AND (rn.times_seen = 0 OR rn.srs_due_at IS NULL OR rn.srs_due_at <= now()))::int AS due_count,
       count(rn.id) FILTER (WHERE rn.is_user_move = true AND rn.times_seen = 0)::int AS new_count,
       count(rn.id) FILTER (WHERE rn.is_user_move = true AND rn.fsrs_scheduled_days >= 21)::int AS mastered_count
     FROM repertoires r
     LEFT JOIN repertoire_nodes rn ON rn.repertoire_id = r.id
     WHERE r.user_id = $1
     GROUP BY r.id
     ORDER BY r.updated_at DESC, r.created_at DESC`,
    [userId]
  );

  return rows.map((r) => ({
    id: String(r.id),
    user_id: String(r.user_id),
    name: String(r.name),
    color: r.color === "black" ? "black" : "white",
    description: r.description ? String(r.description) : "",
    source: (r.source as Repertoire["source"]) ?? "custom",
    total_positions: Number(r.total_positions ?? 0),
    trainable_moves: Number(r.trainable_moves ?? 0),
    due_count: Number(r.due_count ?? 0),
    new_count: Number(r.new_count ?? 0),
    mastered_count: Number(r.mastered_count ?? 0),
    created_at: new Date(String(r.created_at)).toISOString(),
    updated_at: new Date(String(r.updated_at)).toISOString(),
  }));
}

export async function getRepertoireById(
  repertoireId: string,
  userId: string
): Promise<Repertoire | null> {
  const all = await listRepertoiresForUser(userId);
  return all.find((r) => r.id === repertoireId) ?? null;
}

export async function createRepertoire(params: {
  userId: string;
  name: string;
  color: "white" | "black";
  description?: string;
  source?: Repertoire["source"];
}): Promise<Repertoire> {
  await ensureSchema();
  const pool = getPool();
  const { rows } = await pool.query(
    `INSERT INTO repertoires (user_id, name, color, description, source)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING *`,
    [
      params.userId,
      params.name.trim(),
      params.color,
      params.description ?? "",
      params.source ?? "custom",
    ]
  );
  const r = rows[0] as Record<string, unknown>;
  return {
    id: String(r.id),
    user_id: String(r.user_id),
    name: String(r.name),
    color: r.color === "black" ? "black" : "white",
    description: String(r.description ?? ""),
    source: (r.source as Repertoire["source"]) ?? "custom",
    total_positions: 0,
    trainable_moves: 0,
    due_count: 0,
    new_count: 0,
    mastered_count: 0,
    created_at: new Date(String(r.created_at)).toISOString(),
    updated_at: new Date(String(r.updated_at)).toISOString(),
  };
}

export async function deleteRepertoire(repertoireId: string, userId: string): Promise<boolean> {
  await ensureSchema();
  const pool = getPool();
  const { rowCount } = await pool.query(
    `DELETE FROM repertoires WHERE id = $1 AND user_id = $2`,
    [repertoireId, userId]
  );
  return (rowCount ?? 0) > 0;
}

export async function getRepertoireNodes(
  repertoireId: string,
  userId: string
): Promise<RepertoireNode[]> {
  await ensureSchema();
  const pool = getPool();
  const { rows } = await pool.query(
    `SELECT * FROM repertoire_nodes
     WHERE repertoire_id = $1 AND user_id = $2
     ORDER BY ply ASC, created_at ASC`,
    [repertoireId, userId]
  );
  return rows.map((row) => mapRepertoireNode(row as Record<string, unknown>, true));
}

export async function importFlatMovesIntoRepertoire(params: {
  repertoireId: string;
  userId: string;
  moves: Array<{
    fen: string;
    parentFen: string;
    moveUci: string;
    moveSan: string;
    ply: number;
    isUserMove: boolean;
    comment: string;
    nag: string | null;
  }>;
}): Promise<number> {
  if (params.moves.length === 0) return 0;
  await ensureSchema();
  const pool = getPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const existingRes = await client.query(
      `SELECT id, fen FROM repertoire_nodes WHERE repertoire_id = $1`,
      [params.repertoireId]
    );
    const fenToId = new Map<string, string>();
    for (const r of existingRes.rows) {
      fenToId.set(String(r.fen), String(r.id));
    }

    let inserted = 0;
    const sorted = [...params.moves].sort((a, b) => a.ply - b.ply);

    for (const mv of sorted) {
      const parentId = fenToId.get(mv.parentFen) ?? null;
      const eco = lookupOpening(mv.fen);
      const res = await client.query(
        `INSERT INTO repertoire_nodes
          (repertoire_id, user_id, parent_id, fen, parent_fen, move_uci, move_san, ply, is_user_move, comment, nag, opening_eco, opening_name)
         VALUES
          ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (repertoire_id, parent_fen, move_uci)
         DO UPDATE SET
          comment = CASE WHEN length(EXCLUDED.comment) > 0 THEN EXCLUDED.comment ELSE repertoire_nodes.comment END,
          nag = COALESCE(EXCLUDED.nag, repertoire_nodes.nag)
         RETURNING id, (xmax = 0) AS was_inserted`,
        [
          params.repertoireId,
          params.userId,
          parentId,
          mv.fen,
          mv.parentFen,
          mv.moveUci,
          mv.moveSan,
          mv.ply,
          mv.isUserMove,
          mv.comment ?? "",
          mv.nag ?? null,
          eco?.eco ?? null,
          eco?.name ?? null,
        ]
      );
      const row = res.rows[0];
      if (row) {
        fenToId.set(mv.fen, String(row.id));
        if (row.was_inserted) inserted++;
      }
    }

    await client.query(`UPDATE repertoires SET updated_at = now() WHERE id = $1`, [
      params.repertoireId,
    ]);
    await client.query("COMMIT");
    return inserted;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function addRepertoireMove(params: {
  repertoireId: string;
  userId: string;
  parentId: string | null;
  parentFen: string;
  moveUci: string;
  moveSan: string;
  fen: string;
  ply: number;
  isUserMove: boolean;
  comment?: string;
}): Promise<RepertoireNode> {
  await ensureSchema();
  const pool = getPool();
  let safeParentId: string | null = null;
  if (params.parentId) {
    const pRes = await pool.query(
      `SELECT id FROM repertoire_nodes WHERE id = $1 AND repertoire_id = $2 AND user_id = $3 LIMIT 1`,
      [params.parentId, params.repertoireId, params.userId]
    );
    if (pRes.rows.length > 0) safeParentId = String(pRes.rows[0].id);
  }
  const eco = lookupOpening(params.fen);
  const { rows } = await pool.query(
    `INSERT INTO repertoire_nodes
      (repertoire_id, user_id, parent_id, fen, parent_fen, move_uci, move_san, ply, is_user_move, comment, opening_eco, opening_name)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     ON CONFLICT (repertoire_id, parent_fen, move_uci)
     DO UPDATE SET
      comment = CASE WHEN length(EXCLUDED.comment) > 0 THEN EXCLUDED.comment ELSE repertoire_nodes.comment END
     RETURNING *`,
    [
      params.repertoireId,
      params.userId,
      safeParentId,
      params.fen,
      params.parentFen,
      params.moveUci,
      params.moveSan,
      params.ply,
      params.isUserMove,
      params.comment ?? "",
      eco?.eco ?? null,
      eco?.name ?? null,
    ]
  );
  await pool.query(`UPDATE repertoires SET updated_at = now() WHERE id = $1 AND user_id = $2`, [
    params.repertoireId,
    params.userId,
  ]);
  return mapRepertoireNode(rows[0] as Record<string, unknown>, true);
}

export async function updateRepertoireNodeComment(
  nodeId: string,
  repertoireId: string,
  userId: string,
  comment: string
): Promise<boolean> {
  await ensureSchema();
  const pool = getPool();
  const { rowCount } = await pool.query(
    `UPDATE repertoire_nodes SET comment = $1 WHERE id = $2 AND repertoire_id = $3 AND user_id = $4`,
    [comment, nodeId, repertoireId, userId]
  );
  return (rowCount ?? 0) > 0;
}

export async function deleteRepertoireNodeSubtree(
  nodeId: string,
  repertoireId: string,
  userId: string
): Promise<number> {
  await ensureSchema();
  const pool = getPool();
  const { rowCount } = await pool.query(
    `DELETE FROM repertoire_nodes WHERE id = $1 AND repertoire_id = $2 AND user_id = $3`,
    [nodeId, repertoireId, userId]
  );
  return rowCount ?? 0;
}

export async function listRepertoireTrainCards(params: {
  userId: string;
  repertoireId?: string;
  mode?: RepertoireTrainMode;
  limit?: number;
}): Promise<RepertoireTrainCard[]> {
  await ensureSchema();
  const pool = getPool();
  const mode = params.mode ?? "due";
  const limit = Math.max(1, Math.min(100, params.limit ?? 25));

  const values: Array<string | number> = [params.userId];
  const repFilter = params.repertoireId
    ? (() => {
        values.push(params.repertoireId);
        return `AND rn.repertoire_id = $${values.length}`;
      })()
    : "";

  let modeFilter = "";
  if (mode === "due") {
    modeFilter = `AND (rn.times_seen = 0 OR rn.srs_due_at IS NULL OR rn.srs_due_at <= now())`;
  } else if (mode === "new") {
    modeFilter = `AND rn.times_seen = 0`;
  } else if (mode === "weak") {
    modeFilter = `AND rn.times_seen > 0 AND (rn.fsrs_lapses > 0 OR (rn.times_correct::float / nullif(rn.times_seen,0)) < 0.85)`;
  }

  values.push(limit);
  const { rows: targetRows } = await pool.query(
    `SELECT rn.*, r.name AS repertoire_name, r.color AS repertoire_color
     FROM repertoire_nodes rn
     JOIN repertoires r ON r.id = rn.repertoire_id
     WHERE rn.user_id = $1
       AND rn.is_user_move = true
       ${repFilter}
       ${modeFilter}
     ORDER BY
       CASE WHEN rn.times_seen > 0 AND rn.srs_due_at <= now() THEN 0 WHEN rn.times_seen = 0 THEN 1 ELSE 2 END ASC,
       rn.srs_due_at ASC NULLS LAST,
       rn.ply ASC
     LIMIT $${values.length}`,
    values
  );

  if (targetRows.length === 0) return [];

  const repIds = Array.from(new Set(targetRows.map((r) => String(r.repertoire_id))));
  const { rows: allRepNodes } = await pool.query(
    `SELECT id, repertoire_id, parent_id, fen, parent_fen, move_uci, move_san, ply, comment
     FROM repertoire_nodes
     WHERE repertoire_id = ANY($1::uuid[])`,
    [repIds]
  );

  const byId = new Map<string, Record<string, unknown>>();
  const byRepAndFen = new Map<string, Record<string, unknown>>();
  for (const n of allRepNodes) {
    byId.set(String(n.id), n as Record<string, unknown>);
    byRepAndFen.set(`${String(n.repertoire_id)}|${String(n.fen)}`, n as Record<string, unknown>);
  }

  return targetRows.map((row) => {
    const node = mapRepertoireNode(row as Record<string, unknown>, true);
    const line: Array<{
      move_uci: string;
      move_san: string;
      fen: string;
      ply: number;
      comment: string;
    }> = [];
    let cursor: Record<string, unknown> | undefined = row as Record<string, unknown>;
    const visited = new Set<string>();

    while (cursor && !visited.has(String(cursor.id))) {
      visited.add(String(cursor.id));
      line.push({
        move_uci: String(cursor.move_uci),
        move_san: String(cursor.move_san),
        fen: String(cursor.fen),
        ply: Number(cursor.ply),
        comment: cursor.comment ? String(cursor.comment) : "",
      });
      const pid = cursor.parent_id ? String(cursor.parent_id) : null;
      if (pid && byId.has(pid)) {
        cursor = byId.get(pid);
      } else {
        cursor = byRepAndFen.get(`${String(cursor.repertoire_id)}|${String(cursor.parent_fen)}`);
      }
    }
    line.reverse();

    return {
      node,
      repertoire_name: String(row.repertoire_name),
      repertoire_color: row.repertoire_color === "black" ? "black" : "white",
      line_moves: line,
    };
  });
}

export async function listRepertoireLineDrills(params: {
  userId: string;
  repertoireId?: string;
  mode?: RepertoireTrainMode;
  limit?: number;
  shuffle?: boolean;
}): Promise<RepertoireLineDrill[]> {
  await ensureSchema();
  const pool = getPool();
  const mode = params.mode ?? "due";
  const limit = Math.max(1, Math.min(30, params.limit ?? 15));

  const repValues: Array<string> = [params.userId];
  const repWhere = params.repertoireId
    ? (() => {
        repValues.push(params.repertoireId);
        return `AND r.id = $${repValues.length}`;
      })()
    : "";

  const { rows: reps } = await pool.query(
    `SELECT id, name, color FROM repertoires r WHERE r.user_id = $1 ${repWhere} ORDER BY updated_at DESC`,
    repValues
  );
  if (reps.length === 0) return [];

  const repIds = reps.map((r) => String(r.id));
  const { rows: nodeRows } = await pool.query(
    `SELECT * FROM repertoire_nodes WHERE user_id = $1 AND repertoire_id = ANY($2::uuid[]) ORDER BY ply ASC`,
    [params.userId, repIds]
  );

  const drills: RepertoireLineDrill[] = [];

  for (const rep of reps) {
    const repId = String(rep.id);
    const repName = String(rep.name);
    const repColor: "white" | "black" = rep.color === "black" ? "black" : "white";
    const repNodes = nodeRows
      .filter((r) => String(r.repertoire_id) === repId)
      .map((r) => mapRepertoireNode(r as Record<string, unknown>, true));

    if (repNodes.length === 0) continue;

    drills.push(
      ...buildRepertoireLineDrillsFromNodes({
        repertoire: { id: repId, name: repName, color: repColor },
        nodes: repNodes,
        mode,
        nowMs: Date.now(),
        shuffle: params.shuffle,
      })
    );
  }

  if (params.shuffle) {
    for (let i = drills.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [drills[i], drills[j]] = [drills[j], drills[i]];
    }
  } else {
    drills.sort((a, b) => b.due_user_moves - a.due_user_moves || a.steps.length - b.steps.length);
  }

  return drills.slice(0, limit);
}

export async function applyRepertoireNodeFsrsRating(
  userId: string,
  nodeId: string,
  choice: FsrsRatingChoice,
  options?: { mistakes?: number; revealed?: boolean }
): Promise<boolean> {
  await ensureSchema();
  const pool = getPool();
  const { rows } = await pool.query(
    `SELECT times_seen, times_correct, srs_due_at, last_reviewed_at,
            fsrs_state, fsrs_stability, fsrs_difficulty, fsrs_elapsed_days,
            fsrs_scheduled_days, fsrs_reps, fsrs_lapses, fsrs_learning_steps
     FROM repertoire_nodes WHERE id = $1 AND user_id = $2`,
    [nodeId, userId]
  );
  if (!rows.length) return false;
  const r = rows[0] as Record<string, unknown>;

  const next = computeNextFsrsState(
    {
      times_seen: Number(r.times_seen ?? 0),
      times_correct: Number(r.times_correct ?? 0),
      srs_due_at: r.srs_due_at ? String(r.srs_due_at) : null,
      last_reviewed_at: r.last_reviewed_at ? String(r.last_reviewed_at) : null,
      fsrs_state: Number(r.fsrs_state ?? 0),
      fsrs_stability: Number(r.fsrs_stability ?? 0),
      fsrs_difficulty: Number(r.fsrs_difficulty ?? 5),
      fsrs_elapsed_days: Number(r.fsrs_elapsed_days ?? 0),
      fsrs_scheduled_days: Number(r.fsrs_scheduled_days ?? 0),
      fsrs_reps: Number(r.fsrs_reps ?? 0),
      fsrs_lapses: Number(r.fsrs_lapses ?? 0),
      fsrs_learning_steps: Number(r.fsrs_learning_steps ?? 0),
    },
    choice,
    options
  );

  const { rowCount } = await pool.query(
    `UPDATE repertoire_nodes
     SET times_seen = times_seen + 1,
         times_correct = times_correct + $1,
         srs_due_at = $2,
         last_reviewed_at = now(),
         fsrs_state = $3,
         fsrs_stability = $4,
         fsrs_difficulty = $5,
         fsrs_elapsed_days = $6,
         fsrs_scheduled_days = $7,
         fsrs_reps = $8,
         fsrs_lapses = $9,
         fsrs_learning_steps = $10
     WHERE id = $11 AND user_id = $12`,
    [
      next.earnedCorrect,
      next.srs_due_at,
      next.fields.fsrs_state,
      next.fields.fsrs_stability,
      next.fields.fsrs_difficulty,
      next.fields.fsrs_elapsed_days,
      next.fields.fsrs_scheduled_days,
      next.fields.fsrs_reps,
      next.fields.fsrs_lapses,
      next.fields.fsrs_learning_steps,
      nodeId,
      userId,
    ]
  );

  if ((rowCount ?? 0) > 0) {
    await pool.query(
      `INSERT INTO training_logs (user_id, kind, item_id, rating, correct)
       VALUES ($1, 'repertoire', $2, $3, $4)`,
      [userId, nodeId, choiceToNumericRating(choice), next.earnedCorrect > 0]
    );
    return true;
  }
  return false;
}

export async function detectOpeningLeaksForUser(
  userId: string,
  viewerUsernames: string[],
  limit = 25
): Promise<OpeningLeak[]> {
  await ensureSchema();
  const pool = getPool();
  const normalizedNames = new Set(
    viewerUsernames.map((n) => n.trim().toLowerCase()).filter(Boolean)
  );
  if (normalizedNames.size === 0) return [];

  const { rows: repNodes } = await pool.query(
    `SELECT rn.repertoire_id, r.name AS repertoire_name, r.color AS repertoire_color,
            rn.parent_fen, rn.move_uci, rn.move_san, rn.opening_name
     FROM repertoire_nodes rn
     JOIN repertoires r ON r.id = rn.repertoire_id
     WHERE rn.user_id = $1 AND rn.is_user_move = true`,
    [userId]
  );
  if (repNodes.length === 0) return [];

  const expectedByColorAndFen = new Map<
    string,
    Array<{
      repertoire_id: string;
      repertoire_name: string;
      repertoire_color: "white" | "black";
      move_uci: string;
      move_san: string;
      opening_name: string | null;
    }>
  >();

  for (const rn of repNodes) {
    const color = rn.repertoire_color === "black" ? "black" : "white";
    const key = `${color}|${normalizeFen4(String(rn.parent_fen))}`;
    const list = expectedByColorAndFen.get(key) ?? [];
    list.push({
      repertoire_id: String(rn.repertoire_id),
      repertoire_name: String(rn.repertoire_name),
      repertoire_color: color,
      move_uci: String(rn.move_uci),
      move_san: String(rn.move_san),
      opening_name: rn.opening_name ? String(rn.opening_name) : null,
    });
    expectedByColorAndFen.set(key, list);
  }

  const { rows: recentGames } = await pool.query(
    `SELECT id, pgn, white_username, black_username, result, played_at, opening_name
     FROM games
     WHERE user_id = $1
     ORDER BY played_at DESC
     LIMIT 120`,
    [userId]
  );

  const leaks: OpeningLeak[] = [];
  for (const g of recentGames) {
    if (leaks.length >= limit) break;
    const white = String(g.white_username).toLowerCase();
    const black = String(g.black_username).toLowerCase();
    const userColor: "white" | "black" | null = normalizedNames.has(white)
      ? "white"
      : normalizedNames.has(black)
        ? "black"
        : null;
    if (!userColor) continue;

    try {
      const chess = new Chess();
      chess.loadPgn(decodePgn(String(g.pgn)), { strict: false });
      const history = chess.history({ verbose: true });
      const replay = new Chess();
      const maxPlies = Math.min(history.length, 24);

      for (let i = 0; i < maxPlies; i++) {
        const mv = history[i];
        const moveColor = replay.turn() === "w" ? "white" : "black";
        const fenBefore4 = normalizeFen4(replay.fen());
        const playedUci = `${mv.from}${mv.to}${mv.promotion ?? ""}`;

        if (moveColor === userColor) {
          const prepared = expectedByColorAndFen.get(`${userColor}|${fenBefore4}`);
          if (prepared && prepared.length > 0 && !prepared.some((p) => p.move_uci === playedUci)) {
            const first = prepared[0];
            leaks.push({
              repertoire_id: first.repertoire_id,
              repertoire_name: first.repertoire_name,
              repertoire_color: first.repertoire_color,
              game_id: String(g.id),
              played_at: new Date(String(g.played_at)).toISOString(),
              opponent:
                userColor === "white" ? String(g.black_username) : String(g.white_username),
              game_result: g.result as GameResult,
              ply: i + 1,
              move_number: Math.floor(i / 2) + 1,
              fen: replay.fen(),
              expected_uci: first.move_uci,
              expected_san: first.move_san,
              played_uci: playedUci,
              played_san: mv.san,
              opening_name: first.opening_name ?? (g.opening_name ? String(g.opening_name) : null),
            });
            break;
          }
        }
        replay.move(mv.san);
      }
    } catch {
      // skip malformed PGN
    }
  }

  return leaks;
}

// ============================================================================
// User Games Opening Explorer Index (In-Memory 5-min Cache per User)
// ============================================================================

interface ExplorerIndexBucket {
  total: number;
  wins: number;
  draws: number;
  losses: number;
  moves: Map<
    string,
    { uci: string; san: string; games: number; wins: number; draws: number; losses: number }
  >;
}

const userExplorerCache = new Map<
  string,
  { expiresAt: number; index: Map<string, ExplorerIndexBucket> }
>();

export async function queryUserGamesExplorer(
  userId: string,
  targetFen: string,
  viewerUsernames: string[]
): Promise<ExplorerResponse["userGames"]> {
  const keyFen4 = normalizeFen4(targetFen);
  const cacheKey = `${userId}:${viewerUsernames.map((n) => n.toLowerCase()).sort().join(",")}`;
  const cached = userExplorerCache.get(cacheKey);
  let index = cached && cached.expiresAt > Date.now() ? cached.index : null;

  if (!index) {
    await ensureSchema();
    const pool = getPool();
    const { rows } = await pool.query(
      `SELECT pgn, result
       FROM games
       WHERE user_id = $1
       ORDER BY played_at DESC
       LIMIT 600`,
      [userId]
    );

    index = new Map<string, ExplorerIndexBucket>();

    for (const row of rows) {
      const outcome = String(row.result) as GameResult;
      try {
        const chess = new Chess();
        chess.loadPgn(decodePgn(String(row.pgn)), { strict: false });
        const history = chess.history({ verbose: true });
        const replay = new Chess();
        const maxPlies = Math.min(history.length, 16);

        for (let i = 0; i < maxPlies; i++) {
          const mv = history[i];
          const fen4 = normalizeFen4(replay.fen());
          let bucket = index.get(fen4);
          if (!bucket) {
            bucket = { total: 0, wins: 0, draws: 0, losses: 0, moves: new Map() };
            index.set(fen4, bucket);
          }
          bucket.total++;
          if (outcome === "win") bucket.wins++;
          else if (outcome === "draw") bucket.draws++;
          else bucket.losses++;

          const uci = `${mv.from}${mv.to}${mv.promotion ?? ""}`;
          let mStat = bucket.moves.get(uci);
          if (!mStat) {
            mStat = { uci, san: mv.san, games: 0, wins: 0, draws: 0, losses: 0 };
            bucket.moves.set(uci, mStat);
          }
          mStat.games++;
          if (outcome === "win") mStat.wins++;
          else if (outcome === "draw") mStat.draws++;
          else mStat.losses++;

          replay.move(mv.san);
        }
      } catch {
        // ignore unparseable game
      }
    }

    const nowMs = Date.now();
    for (const [k, v] of userExplorerCache) {
      if (v.expiresAt <= nowMs) userExplorerCache.delete(k);
    }
    while (userExplorerCache.size >= 100) {
      const oldestKey = userExplorerCache.keys().next().value;
      if (oldestKey === undefined) break;
      userExplorerCache.delete(oldestKey);
    }
    userExplorerCache.set(cacheKey, {
      expiresAt: nowMs + 5 * 60 * 1000,
      index,
    });
  }

  const bucket = index.get(keyFen4);
  if (!bucket) {
    return { total: 0, wins: 0, draws: 0, losses: 0, moves: [] };
  }

  const moves = Array.from(bucket.moves.values())
    .sort((a, b) => b.games - a.games)
    .slice(0, 12);

  return {
    total: bucket.total,
    wins: bucket.wins,
    draws: bucket.draws,
    losses: bucket.losses,
    moves,
  };
}

// ============================================================================
// Insights & Overview Analytics
// ============================================================================

function timeControlSqlPredicate(tc: TimeControlCategory, alias = "g"): string {
  if (tc === "all") return "TRUE";
  const col = `${alias}.time_control`;
  const secExpr = `CASE WHEN ${col} ~ '^[0-9]+(\\+[0-9]+)?$' THEN split_part(${col}, '+', 1)::int + coalesce(nullif(split_part(${col}, '+', 2), '')::int, 0) * 40 ELSE NULL END`;
  if (tc === "bullet") return `(${secExpr} IS NOT NULL AND ${secExpr} < 180)`;
  if (tc === "blitz") return `(${secExpr} IS NOT NULL AND ${secExpr} >= 180 AND ${secExpr} < 600)`;
  return `(${secExpr} IS NOT NULL AND ${secExpr} >= 600)`;
}

export async function getInsightsForUser(
  userId: string,
  viewerUsernames: string[],
  timeControl: TimeControlCategory = "all"
): Promise<InsightsData> {
  await ensureSchema();
  const pool = getPool();
  const normalizedNames = viewerUsernames.map((n) => n.trim().toLowerCase()).filter(Boolean);
  const tcGamesSql = timeControlSqlPredicate(timeControl, "g");
  const hasTcFilter = timeControl !== "all";
  const puzJoinSql = hasTcFilter ? "JOIN games g ON g.id = p.game_id" : "";
  const puzWhereTc = hasTcFilter ? `AND ${tcGamesSql}` : "";

  const [
    gameSummaryRes,
    puzzleSummaryRes,
    repSummaryRes,
    openingsRes,
    phasesRes,
    motifsRes,
    activityRes,
    forecastPuzzlesRes,
    forecastRepRes,
    streakRes,
    ratingHistoryRes,
  ] = await Promise.all([
    pool.query(
      `SELECT
         count(*)::int AS total_games,
         count(*) FILTER (WHERE g.status = 'analyzed')::int AS analyzed_games,
         count(*) FILTER (WHERE g.result = 'win')::int AS wins,
         count(*) FILTER (WHERE g.result = 'draw')::int AS draws,
         count(*) FILTER (WHERE g.result = 'loss')::int AS losses,
         avg(
           CASE
             WHEN g.white_accuracy IS NOT NULL AND lower(g.white_username) = ANY($2::text[]) THEN g.white_accuracy
             WHEN g.black_accuracy IS NOT NULL AND lower(g.black_username) = ANY($2::text[]) THEN g.black_accuracy
             ELSE NULL
           END
         ) AS avg_accuracy,
         count(*) FILTER (WHERE lower(g.white_username) = ANY($2::text[]))::int AS w_games,
         count(*) FILTER (WHERE lower(g.white_username) = ANY($2::text[]) AND g.result = 'win')::int AS w_wins,
         count(*) FILTER (WHERE lower(g.white_username) = ANY($2::text[]) AND g.result = 'draw')::int AS w_draws,
         count(*) FILTER (WHERE lower(g.white_username) = ANY($2::text[]) AND g.result = 'loss')::int AS w_losses,
         avg(CASE WHEN g.white_accuracy IS NOT NULL AND lower(g.white_username) = ANY($2::text[]) THEN g.white_accuracy ELSE NULL END) AS w_acc,
         count(*) FILTER (WHERE lower(g.black_username) = ANY($2::text[]))::int AS b_games,
         count(*) FILTER (WHERE lower(g.black_username) = ANY($2::text[]) AND g.result = 'win')::int AS b_wins,
         count(*) FILTER (WHERE lower(g.black_username) = ANY($2::text[]) AND g.result = 'draw')::int AS b_draws,
         count(*) FILTER (WHERE lower(g.black_username) = ANY($2::text[]) AND g.result = 'loss')::int AS b_losses,
         avg(CASE WHEN g.black_accuracy IS NOT NULL AND lower(g.black_username) = ANY($2::text[]) THEN g.black_accuracy ELSE NULL END) AS b_acc
       FROM games g
       WHERE g.user_id = $1 AND ${tcGamesSql}`,
      [userId, normalizedNames]
    ),
    pool.query(
      `SELECT
         count(*)::int AS total,
         count(*) FILTER (WHERE p.times_seen > 0 AND p.srs_due_at IS NOT NULL AND p.srs_due_at <= now())::int AS due,
         count(*) FILTER (WHERE p.times_seen = 0)::int AS unseen,
         count(*) FILTER (WHERE p.fsrs_scheduled_days >= 30 OR p.srs_due_at >= now() + interval '30 days')::int AS mastered
       FROM puzzles p ${puzJoinSql}
       WHERE p.user_id = $1 ${puzWhereTc}`,
      [userId]
    ),
    pool.query(
      `SELECT
         count(*) FILTER (WHERE is_user_move = true AND (times_seen = 0 OR srs_due_at IS NULL OR srs_due_at <= now()))::int AS due,
         count(*) FILTER (WHERE is_user_move = true AND fsrs_scheduled_days >= 21)::int AS mastered
       FROM repertoire_nodes WHERE user_id = $1`,
      [userId]
    ),
    pool.query(
      `WITH game_ops AS (
         SELECT
           trim(split_part(split_part(g.opening_name, ':', 1), ',', 1)) AS family_name,
           min(g.opening_eco) AS eco,
           count(*)::int AS games,
           count(*) FILTER (WHERE g.result = 'win')::int AS wins,
           count(*) FILTER (WHERE g.result = 'draw')::int AS draws,
           count(*) FILTER (WHERE g.result = 'loss')::int AS losses,
           avg(
             CASE
               WHEN g.white_accuracy IS NOT NULL AND lower(g.white_username) = ANY($2::text[]) THEN g.white_accuracy
               WHEN g.black_accuracy IS NOT NULL AND lower(g.black_username) = ANY($2::text[]) THEN g.black_accuracy
               ELSE NULL
             END
           ) AS avg_acc,
           count(*) FILTER (WHERE lower(g.white_username) = ANY($2::text[]))::int AS w_count,
           count(*) FILTER (WHERE lower(g.black_username) = ANY($2::text[]))::int AS b_count
         FROM games g
         WHERE g.user_id = $1 AND g.opening_name IS NOT NULL AND length(trim(g.opening_name)) > 0 AND ${tcGamesSql}
         GROUP BY 1
       ),
       puz_ops AS (
         SELECT
           trim(split_part(split_part(coalesce(p.opening_name, g.opening_name), ':', 1), ',', 1)) AS family_name,
           count(*)::int AS puz_count,
           avg(LEAST(p.eval_drop, 1200))::float AS avg_drop
         FROM puzzles p
         JOIN games g ON g.id = p.game_id
         WHERE p.user_id = $1 AND coalesce(p.opening_name, g.opening_name) IS NOT NULL AND ${tcGamesSql}
         GROUP BY 1
       )
       SELECT go.eco, go.family_name AS name, go.games, go.wins, go.draws, go.losses,
              go.avg_acc, go.w_count, go.b_count,
              coalesce(po.puz_count, 0)::int AS puzzles_count, po.avg_drop
       FROM game_ops go
       LEFT JOIN puz_ops po ON po.family_name = go.family_name
       ORDER BY go.games DESC
       LIMIT 15`,
      [userId, normalizedNames]
    ),
    pool.query(
      `SELECT
         p.phase,
         count(*)::int AS puzzles,
         round(avg(LEAST(p.eval_drop, 1200)))::int AS avg_drop,
         coalesce(sum(p.times_correct)::float / nullif(sum(p.times_seen), 0), 0)::float AS accuracy
       FROM puzzles p ${puzJoinSql}
       WHERE p.user_id = $1 ${puzWhereTc}
       GROUP BY p.phase`,
      [userId]
    ),
    pool.query(
      `SELECT
         m AS motif,
         count(*)::int AS count,
         coalesce(sum(p.times_correct)::float / nullif(sum(p.times_seen), 0), 0)::float AS accuracy
       FROM puzzles p ${puzJoinSql}, unnest(p.motifs) AS m
       WHERE p.user_id = $1 ${puzWhereTc}
       GROUP BY m
       ORDER BY count DESC
       LIMIT 12`,
      [userId]
    ),
    pool.query(
      `SELECT
         to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
         count(*)::int AS count,
         count(*) FILTER (WHERE correct = true)::int AS correct
       FROM training_logs
       WHERE user_id = $1 AND created_at >= now() - interval '90 days'
       GROUP BY 1
       ORDER BY 1 ASC`,
      [userId]
    ),
    pool.query(
      `SELECT
         greatest(0, floor(extract(epoch FROM (srs_due_at - date_trunc('day', now()))) / 86400))::int AS day_offset,
         count(*)::int AS count
       FROM puzzles
       WHERE user_id = $1 AND times_seen > 0 AND srs_due_at IS NOT NULL AND srs_due_at <= now() + interval '14 days'
       GROUP BY 1`,
      [userId]
    ),
    pool.query(
      `SELECT
         greatest(0, floor(extract(epoch FROM (srs_due_at - date_trunc('day', now()))) / 86400))::int AS day_offset,
         count(*)::int AS count
       FROM repertoire_nodes
       WHERE user_id = $1 AND is_user_move = true AND times_seen > 0 AND srs_due_at IS NOT NULL AND srs_due_at <= now() + interval '14 days'
       GROUP BY 1`,
      [userId]
    ),
    pool.query(
      `SELECT DISTINCT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day
       FROM training_logs
       WHERE user_id = $1 AND created_at >= now() - interval '60 days'
       ORDER BY 1 DESC`,
      [userId]
    ),
    pool.query(
      `SELECT
         to_char(date_trunc('week', g.played_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS dt,
         round(avg(
           CASE
             WHEN lower(g.white_username) = ANY($2::text[]) AND g.white_rating IS NOT NULL THEN g.white_rating
             WHEN lower(g.black_username) = ANY($2::text[]) AND g.black_rating IS NOT NULL THEN g.black_rating
             ELSE NULL
           END
         ))::int AS rating,
         count(*)::int AS games
       FROM games g
       WHERE g.user_id = $1
         AND ${tcGamesSql}
         AND (
           (lower(g.white_username) = ANY($2::text[]) AND g.white_rating IS NOT NULL)
           OR (lower(g.black_username) = ANY($2::text[]) AND g.black_rating IS NOT NULL)
         )
       GROUP BY 1
       ORDER BY 1 ASC
       LIMIT 104`,
      [userId, normalizedNames]
    ),
  ]);

  const gs = gameSummaryRes.rows[0] ?? {};
  const ps = puzzleSummaryRes.rows[0] ?? {};
  const rs = repSummaryRes.rows[0] ?? {};

  const activeDays = new Set<string>(streakRes.rows.map((r) => String(r.day)));
  const todayIso = new Date().toISOString().slice(0, 10);
  const yesterdayIso = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  let streakDays = 0;
  let cursorMs = activeDays.has(todayIso)
    ? Date.now()
    : activeDays.has(yesterdayIso)
      ? Date.now() - 86_400_000
      : 0;
  if (cursorMs > 0) {
    while (activeDays.has(new Date(cursorMs).toISOString().slice(0, 10))) {
      streakDays++;
      cursorMs -= 86_400_000;
    }
  }

  const todayLog = activityRes.rows.find((r) => String(r.day) === todayIso);
  const reviewedToday = Number(todayLog?.count ?? 0);

  const puzByOffset = new Map<number, number>();
  for (const r of forecastPuzzlesRes.rows) {
    puzByOffset.set(Math.min(13, Math.max(0, Number(r.day_offset ?? 0))), Number(r.count ?? 0));
  }
  const repByOffset = new Map<number, number>();
  for (const r of forecastRepRes.rows) {
    repByOffset.set(Math.min(13, Math.max(0, Number(r.day_offset ?? 0))), Number(r.count ?? 0));
  }
  const forecast = Array.from({ length: 14 }, (_, idx) => {
    const d = new Date(Date.now() + idx * 86_400_000);
    return {
      dayOffset: idx,
      label:
        idx === 0
          ? "Today"
          : idx === 1
            ? "Tomorrow"
            : d.toLocaleDateString("en-US", { weekday: "short" }),
      puzzlesDue: puzByOffset.get(idx) ?? 0,
      repertoireDue: repByOffset.get(idx) ?? 0,
    };
  });

  const { rows: clockRows } = await pool.query(
    `SELECT p.move_number, p.player_color, g.pgn
     FROM puzzles p
     JOIN games g ON g.id = p.game_id
     WHERE p.user_id = $1
     ORDER BY p.created_at DESC
     LIMIT 120`,
    [userId]
  );
  let lowClockBlunders = 0;
  let normalClockBlunders = 0;
  for (const cr of clockRows) {
    try {
      const decoded = decodePgn(String(cr.pgn));
      const clkMatches = Array.from(decoded.matchAll(/\[%clk\s+(\d+):(\d+):(\d+(?:\.\d+)?)\]/g));
      if (clkMatches.length === 0) continue;
      const plyIdx =
        cr.player_color === "white"
          ? Math.max(0, (Number(cr.move_number) - 1) * 2)
          : Math.max(0, (Number(cr.move_number) - 1) * 2 + 1);
      const match = clkMatches[plyIdx];
      if (!match) continue;
      const sec =
        parseInt(match[1], 10) * 3600 + parseInt(match[2], 10) * 60 + parseFloat(match[3]);
      if (sec <= 60) lowClockBlunders++;
      else normalClockBlunders++;
    } catch {
      // ignore
    }
  }

  return {
    summary: {
      totalGames: Number(gs.total_games ?? 0),
      analyzedGames: Number(gs.analyzed_games ?? 0),
      wins: Number(gs.wins ?? 0),
      draws: Number(gs.draws ?? 0),
      losses: Number(gs.losses ?? 0),
      avgAccuracy:
        gs.avg_accuracy !== null && gs.avg_accuracy !== undefined
          ? Number(Number(gs.avg_accuracy).toFixed(1))
          : null,
      totalPuzzles: Number(ps.total ?? 0),
      puzzlesDue: Number(ps.due ?? 0),
      puzzlesUnseen: Number(ps.unseen ?? 0),
      puzzlesMastered: Number(ps.mastered ?? 0),
      repertoireDue: Number(rs.due ?? 0),
      repertoireMastered: Number(rs.mastered ?? 0),
      streakDays,
      reviewedToday,
      whiteStats: {
        games: Number(gs.w_games ?? 0),
        wins: Number(gs.w_wins ?? 0),
        draws: Number(gs.w_draws ?? 0),
        losses: Number(gs.w_losses ?? 0),
        avgAccuracy: gs.w_acc !== null && gs.w_acc !== undefined ? Number(Number(gs.w_acc).toFixed(1)) : null,
      },
      blackStats: {
        games: Number(gs.b_games ?? 0),
        wins: Number(gs.b_wins ?? 0),
        draws: Number(gs.b_draws ?? 0),
        losses: Number(gs.b_losses ?? 0),
        avgAccuracy: gs.b_acc !== null && gs.b_acc !== undefined ? Number(Number(gs.b_acc).toFixed(1)) : null,
      },
    },
    openings: openingsRes.rows.map((r) => {
      const wc = Number(r.w_count ?? 0);
      const bc = Number(r.b_count ?? 0);
      const color: "white" | "black" | "mixed" =
        wc > 0 && bc === 0 ? "white" : bc > 0 && wc === 0 ? "black" : "mixed";
      return {
        eco: String(r.eco),
        name: String(r.name),
        color,
        games: Number(r.games ?? 0),
        wins: Number(r.wins ?? 0),
        draws: Number(r.draws ?? 0),
        losses: Number(r.losses ?? 0),
        avgAccuracy:
          r.avg_acc !== null && r.avg_acc !== undefined
            ? Number(Number(r.avg_acc).toFixed(1))
            : null,
        puzzlesCount: Number(r.puzzles_count ?? 0),
        avgEvalDrop:
          r.avg_drop !== null && r.avg_drop !== undefined ? Math.round(Number(r.avg_drop)) : null,
      };
    }),
    phases: phasesRes.rows.map((r) => ({
      phase: r.phase as PuzzlePhase,
      puzzles: Number(r.puzzles ?? 0),
      avgDrop: Number(r.avg_drop ?? 0),
      accuracy: Number(r.accuracy ?? 0),
    })),
    motifs: motifsRes.rows.map((r) => ({
      motif: String(r.motif),
      count: Number(r.count ?? 0),
      accuracy: Number(r.accuracy ?? 0),
    })),
    activityHeatmap: activityRes.rows.map((r) => ({
      date: String(r.day),
      count: Number(r.count ?? 0),
      correct: Number(r.correct ?? 0),
    })),
    forecast,
    timeTrouble: {
      lowClockBlunders,
      normalClockBlunders,
    },
    ratingHistory: ratingHistoryRes.rows
      .filter((r) => r.rating !== null && r.rating !== undefined)
      .map((r) => ({
        date: String(r.dt),
        rating: Number(r.rating),
        games: Number(r.games ?? 0),
      })),
    timeControl,
  };
}

// ============================================================================
// Opening Mistakes Explorer & Auto-Repertoire Generator from Real Games
// ============================================================================

export async function listOpeningMistakesForUser(
  userId: string,
  viewerUsernames: string[],
  options?: {
    color?: "white" | "black" | "all";
    opening?: string;
    sort?: "severity" | "recent";
    limit?: number;
  }
): Promise<{
  mistakes: OpeningMistakeItem[];
  summary: {
    total: number;
    whiteCount: number;
    blackCount: number;
    colorCounts: { all: number; white: number; black: number };
    topOpenings: Array<{ name: string; eco: string; count: number; avgDrop: number }>;
  };
}> {
  await ensureSchema();
  const pool = getPool();
  const normalizedNames = new Set(
    viewerUsernames.map((n) => n.trim().toLowerCase()).filter(Boolean)
  );
  const limit = Math.max(1, Math.min(options?.limit ?? 60, 150));

  const params: Array<string | number> = [userId];
  const filters: string[] = [
    "p.user_id = $1",
    "(p.phase = 'opening' OR p.move_number <= 15)",
  ];

  if (options?.color && options.color !== "all") {
    params.push(options.color);
    filters.push(`p.player_color = $${params.length}`);
  }
  if (options?.opening && options.opening !== "all") {
    params.push(options.opening);
    filters.push(
      `(coalesce(p.opening_eco, g.opening_eco) = $${params.length} OR trim(split_part(split_part(coalesce(p.opening_name, g.opening_name, ''), ':', 1), ',', 1)) = $${params.length})`
    );
  }

  const orderSql =
    options?.sort === "recent"
      ? "g.played_at DESC, LEAST(p.eval_drop, 1200) DESC"
      : "(CASE WHEN p.eval_drop >= 9000 THEN 1 ELSE 0 END) DESC, LEAST(p.eval_drop, 1200) DESC, g.played_at DESC";

  const summaryParams: Array<string | number> = [userId];
  const summaryFilters: string[] = [
    "p.user_id = $1",
    "(p.phase = 'opening' OR p.move_number <= 15)",
  ];
  if (options?.opening && options.opening !== "all") {
    summaryParams.push(options.opening);
    summaryFilters.push(
      `(coalesce(p.opening_eco, g.opening_eco) = $${summaryParams.length} OR trim(split_part(split_part(coalesce(p.opening_name, g.opening_name, ''), ':', 1), ',', 1)) = $${summaryParams.length})`
    );
  }

  const topFilters: string[] = [
    "p.user_id = $1",
    "(p.phase = 'opening' OR p.move_number <= 15)",
    "coalesce(p.opening_name, g.opening_name) IS NOT NULL",
    "length(trim(coalesce(p.opening_name, g.opening_name))) > 0",
  ];
  const topParams: Array<string | number> = [userId];
  if (options?.color && options.color !== "all") {
    topParams.push(options.color);
    topFilters.push(`p.player_color = $${topParams.length}`);
  }

  const limitParamIdx = params.length + 1;
  const [rowsRes, summaryRes, colorTabsRes, topOpeningsRes] = await Promise.all([
    pool.query(
      `SELECT p.id AS puzzle_id, p.game_id, p.fen, p.blunder_move, p.solution_move, p.solution_san,
              p.eval_drop::int AS raw_eval_drop,
              p.motifs,
              LEAST(p.eval_drop, 1200)::int AS eval_drop,
              p.move_number, p.player_color,
              coalesce(p.opening_eco, g.opening_eco) AS opening_eco,
              coalesce(p.opening_name, g.opening_name) AS opening_name,
              trim(split_part(split_part(coalesce(p.opening_name, g.opening_name, 'Unclassified'), ':', 1), ',', 1)) AS opening_family,
              g.white_username, g.black_username, g.result, g.played_at, g.pgn,
              p.times_seen, p.times_correct
       FROM puzzles p
       JOIN games g ON g.id = p.game_id
       WHERE ${filters.join(" AND ")}
       ORDER BY ${orderSql}
       LIMIT $${limitParamIdx}`,
      [...params, limit]
    ),
    pool.query(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE p.player_color = 'white')::int AS white_count,
              count(*) FILTER (WHERE p.player_color = 'black')::int AS black_count
       FROM puzzles p
       JOIN games g ON g.id = p.game_id
       WHERE ${filters.join(" AND ")}`,
      params
    ),
    pool.query(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE p.player_color = 'white')::int AS white_count,
              count(*) FILTER (WHERE p.player_color = 'black')::int AS black_count
       FROM puzzles p
       JOIN games g ON g.id = p.game_id
       WHERE ${summaryFilters.join(" AND ")}`,
      summaryParams
    ),
    pool.query(
      `SELECT trim(split_part(split_part(coalesce(p.opening_name, g.opening_name), ':', 1), ',', 1)) AS name,
              min(coalesce(p.opening_eco, g.opening_eco)) AS eco,
              count(*)::int AS count,
              round(avg(LEAST(p.eval_drop, 1200)))::int AS avg_drop
       FROM puzzles p
       JOIN games g ON g.id = p.game_id
       WHERE ${topFilters.join(" AND ")}
       GROUP BY 1
       ORDER BY count DESC
       LIMIT 15`,
      topParams
    ),
  ]);

  const mistakes: OpeningMistakeItem[] = rowsRes.rows.map((r) => {
    const fen = String(r.fen);
    const blunderMove = String(r.blunder_move);
    const solutionSan = String(r.solution_san);
    const playerColor: "white" | "black" = r.player_color === "black" ? "black" : "white";
    const moveNumber = Number(r.move_number ?? 1);
    const ply =
      playerColor === "white"
        ? Math.max(1, (moveNumber - 1) * 2 + 1)
        : Math.max(2, (moveNumber - 1) * 2 + 2);

    let blunderSan = blunderMove;
    try {
      const c = new Chess(fen);
      const mv = c.move({
        from: blunderMove.slice(0, 2),
        to: blunderMove.slice(2, 4),
        promotion: blunderMove.length > 4 ? blunderMove[4] : undefined,
      });
      if (mv) blunderSan = mv.san;
    } catch {
      // keep uci
    }

    let fixPgn: string | null = null;
    try {
      const fullGame = new Chess();
      fullGame.loadPgn(decodePgn(String(r.pgn)), { strict: false });
      const hist = fullGame.history({ verbose: true });
      const targetBeforePly = Math.min(hist.length, ply - 1);
      if (targetBeforePly > 0) {
        const lineGame = new Chess();
        for (let i = 0; i < targetBeforePly; i++) {
          lineGame.move(hist[i].san);
        }
        lineGame.move({
          from: String(r.solution_move).slice(0, 2),
          to: String(r.solution_move).slice(2, 4),
          promotion: String(r.solution_move).length > 4 ? String(r.solution_move)[4] : undefined,
        });
        const movesList = lineGame.history();
        const tokens: string[] = [];
        for (let i = 0; i < movesList.length; i++) {
          if (i % 2 === 0) tokens.push(`${i / 2 + 1}.`);
          tokens.push(movesList[i]);
        }
        fixPgn = tokens.join(" ") + " *";
      }
    } catch {
      fixPgn = null;
    }

    const white = String(r.white_username);
    const black = String(r.black_username);
    const opponent =
      normalizedNames.has(white.toLowerCase())
        ? black
        : normalizedNames.has(black.toLowerCase())
          ? white
          : playerColor === "white"
            ? black
            : white;

    return {
      puzzle_id: String(r.puzzle_id),
      game_id: String(r.game_id),
      fen,
      blunder_move: blunderMove,
      blunder_san: blunderSan,
      solution_move: String(r.solution_move),
      solution_san: solutionSan,
      eval_drop: Number(r.eval_drop ?? 0),
      is_mate:
        Number(r.raw_eval_drop ?? r.eval_drop ?? 0) >= 9000 ||
        (Array.isArray(r.motifs) && r.motifs.includes("mate")),
      move_number: moveNumber,
      ply,
      player_color: playerColor,
      opening_eco: r.opening_eco ? String(r.opening_eco) : null,
      opening_name: r.opening_name ? String(r.opening_name) : null,
      opening_family: String(r.opening_family ?? "Unclassified"),
      opponent,
      game_result: r.result as GameResult,
      played_at: new Date(String(r.played_at)).toISOString(),
      times_seen: Number(r.times_seen ?? 0),
      times_correct: Number(r.times_correct ?? 0),
      fix_pgn: fixPgn,
    };
  });

  const sRow = summaryRes.rows[0] ?? {};
  const cRow = colorTabsRes.rows[0] ?? {};
  return {
    mistakes,
    summary: {
      total: Number(sRow.total ?? 0),
      whiteCount: Number(sRow.white_count ?? 0),
      blackCount: Number(sRow.black_count ?? 0),
      colorCounts: {
        all: Number(cRow.total ?? 0),
        white: Number(cRow.white_count ?? 0),
        black: Number(cRow.black_count ?? 0),
      },
      topOpenings: topOpeningsRes.rows.map((r) => ({
        name: String(r.name),
        eco: r.eco ? String(r.eco) : "",
        count: Number(r.count ?? 0),
        avgDrop: Number(r.avg_drop ?? 0),
      })),
    },
  };
}

export async function generateRepertoireFromUserGames(params: {
  userId: string;
  color: "white" | "black";
  viewerUsernames: string[];
  name?: string;
  maxGames?: number;
  minFrequency?: number;
  maxPly?: number;
}): Promise<{
  repertoire: Repertoire;
  importedMoves: number;
  gamesScanned: number;
  habitWarnings: HabitWarning[];
}> {
  await ensureSchema();
  const pool = getPool();
  const normalizedNames = params.viewerUsernames.map((n) => n.trim().toLowerCase()).filter(Boolean);
  let targetNames = normalizedNames;

  if (targetNames.length === 0) {
    const { rows: topNames } = await pool.query(
      `SELECT lower(n) AS uname
       FROM (
         SELECT white_username AS n FROM games WHERE user_id = $1
         UNION ALL
         SELECT black_username AS n FROM games WHERE user_id = $1
       ) sub
       GROUP BY 1
       ORDER BY count(*) DESC
       LIMIT 2`,
      [params.userId]
    );
    targetNames = topNames.map((r) => String(r.uname));
  }

  const maxGames = Math.max(20, Math.min(params.maxGames ?? 400, 1000));
  const maxPly = Math.max(4, Math.min(params.maxPly ?? 12, 20));

  const colExpr = params.color === "white" ? "lower(white_username)" : "lower(black_username)";
  const [gamesRes, blundersRes] = await Promise.all([
    targetNames.length > 0
      ? pool.query(
          `SELECT pgn, result FROM games WHERE user_id = $1 AND ${colExpr} = ANY($2::text[]) ORDER BY played_at DESC LIMIT $3`,
          [params.userId, targetNames, maxGames]
        )
      : pool.query(
          `SELECT pgn, result FROM games WHERE user_id = $1 ORDER BY played_at DESC LIMIT $2`,
          [params.userId, maxGames]
        ),
    pool.query(
      `SELECT fen, blunder_move, solution_san, max(LEAST(eval_drop, 1200))::int AS drop
       FROM puzzles
       WHERE user_id = $1 AND player_color = $2 AND (phase = 'opening' OR move_number <= 15)
       GROUP BY 1, 2, 3`,
      [params.userId, params.color]
    ),
  ]);
  const gameRows = gamesRes.rows;

  const blunderMap = new Map<string, { solutionSan: string; drop: number }>();
  for (const b of blundersRes.rows) {
    const key = `${normalizeFen4(String(b.fen))}|${String(b.blunder_move)}`;
    const prev = blunderMap.get(key);
    const drop = Number(b.drop ?? 0);
    if (!prev || drop > prev.drop) {
      blunderMap.set(key, { solutionSan: String(b.solution_san), drop });
    }
  }

  interface EdgeStat {
    moveUci: string;
    moveSan: string;
    ply: number;
    isUserMove: boolean;
    nextFen: string;
    nextFen4: string;
    count: number;
    wins: number;
    draws: number;
    losses: number;
  }

  const edgesByParent4 = new Map<string, Map<string, EdgeStat>>();
  for (const row of gameRows) {
    const outcome = String(row.result) as GameResult;
    try {
      const chess = new Chess();
      chess.loadPgn(decodePgn(String(row.pgn)), { strict: false });
      const history = chess.history({ verbose: true });
      const replay = new Chess();
      const cap = Math.min(history.length, maxPly);
      for (let i = 0; i < cap; i++) {
        const mv = history[i];
        const parentFen4 = normalizeFen4(replay.fen());
        const turnColor = replay.turn() === "w" ? "white" : "black";
        const moved = replay.move(mv.san);
        if (!moved) break;
        const uci = `${moved.from}${moved.to}${moved.promotion ?? ""}`;
        const nextFen = replay.fen();
        const nextFen4 = normalizeFen4(nextFen);

        let bucket = edgesByParent4.get(parentFen4);
        if (!bucket) {
          bucket = new Map<string, EdgeStat>();
          edgesByParent4.set(parentFen4, bucket);
        }
        let stat = bucket.get(uci);
        if (!stat) {
          stat = {
            moveUci: uci,
            moveSan: moved.san,
            ply: i + 1,
            isUserMove: turnColor === params.color,
            nextFen,
            nextFen4,
            count: 0,
            wins: 0,
            draws: 0,
            losses: 0,
          };
          bucket.set(uci, stat);
        }
        stat.count++;
        if (outcome === "win") stat.wins++;
        else if (outcome === "draw") stat.draws++;
        else stat.losses++;
      }
    } catch {
      // skip invalid PGN
    }
  }

  const minFreq =
    params.minFrequency ??
    (gameRows.length < 25 ? 2 : gameRows.length < 100 ? 3 : Math.max(4, Math.floor(gameRows.length * 0.025)));

  const startFen = new Chess().fen();
  const startFen4 = normalizeFen4(startFen);
  const collected: Array<{
    fen: string;
    parentFen: string;
    moveUci: string;
    moveSan: string;
    ply: number;
    isUserMove: boolean;
    comment: string;
    nag: string | null;
  }> = [];
  const habitWarnings: HabitWarning[] = [];
  const canonicalFenByFen4 = new Map<string, string>([[startFen4, startFen]]);
  const visitedFen4 = new Set<string>([startFen4]);
  const queue: string[] = [startFen4];

  while (queue.length > 0 && collected.length < 250) {
    const parentFen4 = queue.shift()!;
    const canonicalParentFen = canonicalFenByFen4.get(parentFen4) ?? startFen;
    const bucket = edgesByParent4.get(parentFen4);
    if (!bucket) continue;

    const sorted = Array.from(bucket.values()).sort((a, b) => b.count - a.count);
    const maxBranches = sorted[0]?.isUserMove ? 2 : 4;
    let picked = 0;

    for (const st of sorted) {
      if (st.count < minFreq && !(parentFen4 === startFen4 && picked === 0)) continue;
      if (picked >= maxBranches) break;
      picked++;
      const canonicalNextFen = canonicalFenByFen4.get(st.nextFen4) ?? st.nextFen;
      canonicalFenByFen4.set(st.nextFen4, canonicalNextFen);

      const wr = Math.round(((st.wins + 0.5 * st.draws) / Math.max(1, st.count)) * 100);
      let comment = `Played in ${st.count} of your ${params.color} games (${wr}% score)`;
      let nag: string | null = null;
      if (st.isUserMove) {
        const blunder = blunderMap.get(`${parentFen4}|${st.moveUci}`);
        const warning = evaluateOpeningHabit({
          ply: st.ply,
          moveSan: st.moveSan,
          moveUci: st.moveUci,
          games: st.count,
          winRate: wr,
          blunder,
        });
        if (warning) {
          nag = "?!";
          comment += ` · Habit Alert: ${warning.reason}`;
          habitWarnings.push(warning);
        }
      }

      collected.push({
        fen: canonicalNextFen,
        parentFen: canonicalParentFen,
        moveUci: st.moveUci,
        moveSan: st.moveSan,
        ply: st.ply,
        isUserMove: st.isUserMove,
        comment,
        nag,
      });
      if (!visitedFen4.has(st.nextFen4)) {
        visitedFen4.add(st.nextFen4);
        queue.push(st.nextFen4);
      }
    }
  }

  const colorLabel = params.color === "white" ? "White" : "Black";
  const repertoire = await createRepertoire({
    userId: params.userId,
    name: params.name?.trim() || `${colorLabel} Repertoire (My Games)`,
    color: params.color,
    description: `Extracted from your ${gameRows.length} most recent ${colorLabel.toLowerCase()} games (min ${minFreq} games per branch).`,
    source: "custom",
  });

  const importedMoves =
    collected.length > 0
      ? await importFlatMovesIntoRepertoire({
          repertoireId: repertoire.id,
          userId: params.userId,
          moves: collected,
        })
      : 0;

  return { repertoire, importedMoves, gamesScanned: gameRows.length, habitWarnings: habitWarnings.slice(0, 12) };
}
