import { Pool } from "pg";
import {
  choiceToNumericRating,
  computeNextFsrsState,
  previewFsrsIntervals,
} from "@/lib/fsrs";
import type {
  FsrsRatingChoice,
  Game,
  GameAnalysisSummary,
  GameResult,
  GameStatus,
  Puzzle,
  PuzzlePhase,
  PuzzleProgressStats,
  PuzzleTrainingKind,
  PuzzleTrainingMode,
  StoredMoveAnnotation,
} from "@/types";

type Platform = "lichess" | "chess.com" | "all";
type SyncPlatform = "lichess" | "chess.com";

let poolSingleton: Pool | null = null;
let schemaReady: Promise<void> | null = null;

export function getPool(): Pool {
  if (poolSingleton) return poolSingleton;
  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) {
    throw new Error("Missing DATABASE_URL for Postgres storage");
  }

  poolSingleton = new Pool({
    connectionString,
    ssl: process.env.PGSSL === "true" ? { rejectUnauthorized: false } : undefined,
  });

  return poolSingleton;
}

export async function ensureSchema(): Promise<void> {
  if (schemaReady) return schemaReady;
  schemaReady = (async () => {
    const pool = getPool();
    await pool.query(`
      CREATE TABLE IF NOT EXISTS games (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        lichess_game_id text NOT NULL UNIQUE,
        pgn text NOT NULL,
        white_username text NOT NULL,
        black_username text NOT NULL,
        white_rating integer,
        black_rating integer,
        result text NOT NULL CHECK (result IN ('win','loss','draw')),
        played_at timestamptz NOT NULL,
        time_control text NOT NULL,
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','analyzed','failed')),
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS puzzles (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        game_id uuid NOT NULL,
        user_id uuid NOT NULL,
        fen text NOT NULL,
        blunder_move text NOT NULL,
        solution_move text NOT NULL,
        solution_san text NOT NULL,
        eval_before integer NOT NULL,
        eval_after integer NOT NULL,
        eval_best integer NOT NULL,
        eval_second_best integer,
        eval_drop integer NOT NULL,
        move_number integer NOT NULL,
        player_color text NOT NULL CHECK (player_color IN ('white','black')),
        phase text NOT NULL CHECK (phase IN ('opening','middlegame','endgame')),
        training_kind text NOT NULL DEFAULT 'strict',
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','validated','rejected')),
        times_seen integer NOT NULL DEFAULT 0,
        times_correct integer NOT NULL DEFAULT 0,
        srs_due_at timestamptz,
        srs_ease numeric NOT NULL DEFAULT 2.5,
        last_reviewed_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        solution_line_uci text[] NOT NULL DEFAULT '{}',
        solution_line_san text[] NOT NULL DEFAULT '{}',
        is_brilliant boolean NOT NULL DEFAULT false,
        CONSTRAINT puzzles_game_fk FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS import_sync_cooldowns (
        user_id uuid NOT NULL,
        platform text NOT NULL CHECK (platform IN ('lichess','chess.com')),
        username text NOT NULL,
        last_synced_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (user_id, platform, username)
      );

      ALTER TABLE games ADD COLUMN IF NOT EXISTS opening_eco text;
      ALTER TABLE games ADD COLUMN IF NOT EXISTS opening_name text;
      ALTER TABLE games ADD COLUMN IF NOT EXISTS white_accuracy real;
      ALTER TABLE games ADD COLUMN IF NOT EXISTS black_accuracy real;
      ALTER TABLE games ADD COLUMN IF NOT EXISTS analysis_summary jsonb;
      ALTER TABLE games ADD COLUMN IF NOT EXISTS annotations_json jsonb;

      ALTER TABLE puzzles ADD COLUMN IF NOT EXISTS training_kind text NOT NULL DEFAULT 'strict';
      ALTER TABLE puzzles ADD COLUMN IF NOT EXISTS opening_eco text;
      ALTER TABLE puzzles ADD COLUMN IF NOT EXISTS opening_name text;
      ALTER TABLE puzzles ADD COLUMN IF NOT EXISTS motifs text[] NOT NULL DEFAULT '{}';
      ALTER TABLE puzzles ADD COLUMN IF NOT EXISTS fsrs_state smallint NOT NULL DEFAULT 0;
      ALTER TABLE puzzles ADD COLUMN IF NOT EXISTS fsrs_stability real NOT NULL DEFAULT 0;
      ALTER TABLE puzzles ADD COLUMN IF NOT EXISTS fsrs_difficulty real NOT NULL DEFAULT 5;
      ALTER TABLE puzzles ADD COLUMN IF NOT EXISTS fsrs_elapsed_days integer NOT NULL DEFAULT 0;
      ALTER TABLE puzzles ADD COLUMN IF NOT EXISTS fsrs_scheduled_days integer NOT NULL DEFAULT 0;
      ALTER TABLE puzzles ADD COLUMN IF NOT EXISTS fsrs_reps integer NOT NULL DEFAULT 0;
      ALTER TABLE puzzles ADD COLUMN IF NOT EXISTS fsrs_lapses integer NOT NULL DEFAULT 0;
      ALTER TABLE puzzles ADD COLUMN IF NOT EXISTS fsrs_learning_steps integer NOT NULL DEFAULT 0;

      CREATE TABLE IF NOT EXISTS repertoires (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        name text NOT NULL,
        color text NOT NULL CHECK (color IN ('white','black')),
        description text NOT NULL DEFAULT '',
        source text NOT NULL DEFAULT 'custom',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS repertoire_nodes (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        repertoire_id uuid NOT NULL REFERENCES repertoires(id) ON DELETE CASCADE,
        user_id uuid NOT NULL,
        parent_id uuid REFERENCES repertoire_nodes(id) ON DELETE CASCADE,
        fen text NOT NULL,
        parent_fen text NOT NULL,
        move_uci text NOT NULL,
        move_san text NOT NULL,
        ply integer NOT NULL DEFAULT 0,
        is_user_move boolean NOT NULL DEFAULT false,
        comment text NOT NULL DEFAULT '',
        nag text,
        opening_eco text,
        opening_name text,
        times_seen integer NOT NULL DEFAULT 0,
        times_correct integer NOT NULL DEFAULT 0,
        srs_due_at timestamptz,
        last_reviewed_at timestamptz,
        fsrs_state smallint NOT NULL DEFAULT 0,
        fsrs_stability real NOT NULL DEFAULT 0,
        fsrs_difficulty real NOT NULL DEFAULT 5,
        fsrs_elapsed_days integer NOT NULL DEFAULT 0,
        fsrs_scheduled_days integer NOT NULL DEFAULT 0,
        fsrs_reps integer NOT NULL DEFAULT 0,
        fsrs_lapses integer NOT NULL DEFAULT 0,
        fsrs_learning_steps integer NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS training_logs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        kind text NOT NULL CHECK (kind IN ('puzzle','repertoire')),
        item_id uuid NOT NULL,
        rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 4),
        correct boolean NOT NULL,
        time_spent_ms integer,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE INDEX IF NOT EXISTS games_user_played_at_idx ON games (user_id, played_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS games_user_id_status_idx ON games (user_id, status);
      CREATE INDEX IF NOT EXISTS games_user_opening_idx ON games (user_id, opening_eco);
      CREATE INDEX IF NOT EXISTS puzzles_user_id_srs_due_at_idx ON puzzles (user_id, srs_due_at);
      CREATE INDEX IF NOT EXISTS puzzles_game_id_idx ON puzzles (game_id);
      CREATE INDEX IF NOT EXISTS puzzles_user_motifs_idx ON puzzles USING GIN (motifs);
      CREATE INDEX IF NOT EXISTS import_sync_cooldowns_last_synced_at_idx ON import_sync_cooldowns (last_synced_at DESC);
      CREATE INDEX IF NOT EXISTS repertoires_user_idx ON repertoires (user_id, updated_at DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS repertoire_nodes_unique_move_idx ON repertoire_nodes (repertoire_id, parent_fen, move_uci);
      CREATE INDEX IF NOT EXISTS repertoire_nodes_due_idx ON repertoire_nodes (user_id, repertoire_id, is_user_move, srs_due_at);
      CREATE INDEX IF NOT EXISTS training_logs_user_created_idx ON training_logs (user_id, created_at DESC);
    `);
  })().catch((err) => {
    schemaReady = null;
    throw err;
  });

  return schemaReady;
}

function platformPredicate(platform: Platform): string {
  if (platform === "chess.com") return "g.lichess_game_id LIKE 'cc_%'";
  if (platform === "lichess") return "g.lichess_game_id NOT LIKE 'cc_%'";
  return "TRUE";
}

function mapGame(row: Record<string, unknown>, includeAnnotations = false): Game {
  return {
    id: String(row.id),
    user_id: String(row.user_id),
    lichess_game_id: String(row.lichess_game_id),
    pgn: row.pgn ? String(row.pgn) : "",
    white_username: String(row.white_username),
    black_username: String(row.black_username),
    white_rating: row.white_rating as number | null,
    black_rating: row.black_rating as number | null,
    result: row.result as Game["result"],
    played_at: new Date(String(row.played_at)).toISOString(),
    time_control: String(row.time_control),
    status: row.status as GameStatus,
    opening_eco: row.opening_eco ? String(row.opening_eco) : null,
    opening_name: row.opening_name ? String(row.opening_name) : null,
    white_accuracy:
      row.white_accuracy !== null && row.white_accuracy !== undefined
        ? Number(row.white_accuracy)
        : null,
    black_accuracy:
      row.black_accuracy !== null && row.black_accuracy !== undefined
        ? Number(row.black_accuracy)
        : null,
    analysis_summary: (row.analysis_summary as GameAnalysisSummary | null) ?? null,
    annotations_json: includeAnnotations
      ? ((row.annotations_json as StoredMoveAnnotation[] | null) ?? null)
      : undefined,
    created_at: new Date(String(row.created_at)).toISOString(),
  };
}

function mapPuzzle(row: Record<string, unknown>, withPreviews = true): Puzzle {
  const fsrsFields = {
    times_seen: Number(row.times_seen ?? 0),
    times_correct: Number(row.times_correct ?? 0),
    srs_due_at: row.srs_due_at ? new Date(String(row.srs_due_at)).toISOString() : null,
    srs_ease: Number(row.srs_ease ?? 2.5),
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
    game_id: String(row.game_id),
    user_id: String(row.user_id),
    fen: String(row.fen),
    blunder_move: String(row.blunder_move),
    solution_move: String(row.solution_move),
    solution_san: String(row.solution_san),
    solution_line_uci: (row.solution_line_uci as string[]) ?? [],
    solution_line_san: (row.solution_line_san as string[]) ?? [],
    is_brilliant: Boolean(row.is_brilliant),
    training_kind: row.training_kind === "practice" ? "practice" : "strict",
    eval_before: Number(row.eval_before),
    eval_after: Number(row.eval_after),
    eval_best: Number(row.eval_best),
    eval_second_best: (row.eval_second_best as number | null) ?? null,
    eval_drop: Number(row.eval_drop),
    move_number: Number(row.move_number),
    player_color: row.player_color as "white" | "black",
    phase: row.phase as Puzzle["phase"],
    opening_eco: row.opening_eco ? String(row.opening_eco) : null,
    opening_name: row.opening_name ? String(row.opening_name) : null,
    motifs: Array.isArray(row.motifs) ? (row.motifs as string[]) : [],
    status: row.status as Puzzle["status"],
    ...fsrsFields,
    fsrs_previews: withPreviews ? previewFsrsIntervals(fsrsFields) : undefined,
    game_lichess_id: row.game_lichess_id ? String(row.game_lichess_id) : null,
    game_white_username: row.game_white_username ? String(row.game_white_username) : null,
    game_black_username: row.game_black_username ? String(row.game_black_username) : null,
    game_played_at: row.game_played_at ? new Date(String(row.game_played_at)).toISOString() : null,
    game_time_control: row.game_time_control ? String(row.game_time_control) : null,
    game_result: (row.game_result as Puzzle["game_result"]) ?? null,
    created_at: new Date(String(row.created_at)).toISOString(),
  };
}

export async function upsertGames(rows: Array<Omit<Game, "id" | "created_at">>): Promise<Game[]> {
  if (rows.length === 0) return [];
  await ensureSchema();
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const out: Game[] = [];

    for (const row of rows) {
      const result = await client.query(
        `INSERT INTO games
          (user_id, lichess_game_id, pgn, white_username, black_username, white_rating, black_rating, result, played_at, time_control, status, opening_eco, opening_name)
         VALUES
          ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (lichess_game_id)
         DO UPDATE SET
          pgn = EXCLUDED.pgn,
          white_username = EXCLUDED.white_username,
          black_username = EXCLUDED.black_username,
          white_rating = EXCLUDED.white_rating,
          black_rating = EXCLUDED.black_rating,
          result = EXCLUDED.result,
          played_at = EXCLUDED.played_at,
          time_control = EXCLUDED.time_control,
          opening_eco = COALESCE(games.opening_eco, EXCLUDED.opening_eco),
          opening_name = COALESCE(games.opening_name, EXCLUDED.opening_name)
         WHERE games.user_id = EXCLUDED.user_id
         RETURNING *`,
        [
          row.user_id,
          row.lichess_game_id,
          row.pgn,
          row.white_username,
          row.black_username,
          row.white_rating,
          row.black_rating,
          row.result,
          row.played_at,
          row.time_control,
          row.status,
          row.opening_eco ?? null,
          row.opening_name ?? null,
        ]
      );
      if (result.rows[0]) {
        out.push(mapGame(result.rows[0] as Record<string, unknown>));
      }
    }

    await client.query("COMMIT");
    return out;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function saveGameAnalysis(params: {
  gameId: string;
  userId?: string;
  openingEco: string | null;
  openingName: string | null;
  whiteAccuracy: number | null;
  blackAccuracy: number | null;
  analysisSummary: GameAnalysisSummary | null;
  annotations: StoredMoveAnnotation[] | null;
}): Promise<void> {
  await ensureSchema();
  const pool = getPool();
  const whereClause = params.userId ? "WHERE id = $1 AND user_id = $8" : "WHERE id = $1";
  const values: Array<string | number | null> = [
    params.gameId,
    params.openingEco,
    params.openingName,
    params.whiteAccuracy,
    params.blackAccuracy,
    params.analysisSummary ? JSON.stringify(params.analysisSummary) : null,
    params.annotations ? JSON.stringify(params.annotations) : null,
  ];
  if (params.userId) values.push(params.userId);

  await pool.query(
    `UPDATE games
     SET opening_eco = COALESCE($2, opening_eco),
         opening_name = COALESCE($3, opening_name),
         white_accuracy = COALESCE($4, white_accuracy),
         black_accuracy = COALESCE($5, black_accuracy),
         analysis_summary = COALESCE($6::jsonb, analysis_summary),
         annotations_json = COALESCE($7::jsonb, annotations_json)
     ${whereClause}`,
    values
  );
}

export type PreservedPuzzleProgress = Pick<
  Puzzle,
  | "times_seen"
  | "times_correct"
  | "srs_due_at"
  | "srs_ease"
  | "last_reviewed_at"
  | "fsrs_state"
  | "fsrs_stability"
  | "fsrs_difficulty"
  | "fsrs_elapsed_days"
  | "fsrs_scheduled_days"
  | "fsrs_reps"
  | "fsrs_lapses"
  | "fsrs_learning_steps"
>;

export async function snapshotPuzzleProgressForGame(
  gameId: string,
  userId: string
): Promise<Map<string, PreservedPuzzleProgress>> {
  await ensureSchema();
  const pool = getPool();
  const { rows } = await pool.query(
    `SELECT fen, blunder_move, solution_move,
            times_seen, times_correct, srs_due_at, srs_ease, last_reviewed_at,
            fsrs_state, fsrs_stability, fsrs_difficulty, fsrs_elapsed_days,
            fsrs_scheduled_days, fsrs_reps, fsrs_lapses, fsrs_learning_steps
     FROM puzzles
     WHERE game_id = $1 AND user_id = $2 AND (times_seen > 0 OR fsrs_reps > 0)`,
    [gameId, userId]
  );
  const map = new Map<string, PreservedPuzzleProgress>();
  for (const r of rows) {
    const key = `${String(r.fen)}|${String(r.blunder_move)}|${String(r.solution_move)}`;
    map.set(key, {
      times_seen: Number(r.times_seen ?? 0),
      times_correct: Number(r.times_correct ?? 0),
      srs_due_at: r.srs_due_at ? new Date(String(r.srs_due_at)).toISOString() : null,
      srs_ease: Number(r.srs_ease ?? 2.5),
      last_reviewed_at: r.last_reviewed_at ? new Date(String(r.last_reviewed_at)).toISOString() : null,
      fsrs_state: Number(r.fsrs_state ?? 0),
      fsrs_stability: Number(r.fsrs_stability ?? 0),
      fsrs_difficulty: Number(r.fsrs_difficulty ?? 5),
      fsrs_elapsed_days: Number(r.fsrs_elapsed_days ?? 0),
      fsrs_scheduled_days: Number(r.fsrs_scheduled_days ?? 0),
      fsrs_reps: Number(r.fsrs_reps ?? 0),
      fsrs_lapses: Number(r.fsrs_lapses ?? 0),
      fsrs_learning_steps: Number(r.fsrs_learning_steps ?? 0),
    });
  }
  return map;
}

export async function deletePuzzlesForGame(gameId: string, userId?: string): Promise<void> {
  await ensureSchema();
  const pool = getPool();
  if (userId) {
    await pool.query("DELETE FROM puzzles WHERE game_id = $1 AND user_id = $2", [gameId, userId]);
  } else {
    await pool.query("DELETE FROM puzzles WHERE game_id = $1", [gameId]);
  }
}

function buildGamesFilterClauses(params: {
  userId: string;
  platform: Platform;
  searchQuery?: string;
  result?: GameResult | "all";
  status?: GameStatus | "all";
  color?: "white" | "black" | "all";
  opening?: string;
  viewerUsernames?: string[];
}): { whereSql: string; values: Array<string | number | string[]> } {
  const where: string[] = ["g.user_id = $1", platformPredicate(params.platform)];
  const values: Array<string | number | string[]> = [params.userId];

  const normalizedSearch = params.searchQuery?.trim().toLowerCase() ?? "";
  if (normalizedSearch) {
    values.push(`%${normalizedSearch}%`);
    const idx = values.length;
    where.push(
      `(lower(g.white_username) LIKE $${idx} OR lower(g.black_username) LIKE $${idx} OR lower(coalesce(g.opening_name,'')) LIKE $${idx} OR lower(coalesce(g.opening_eco,'')) LIKE $${idx})`
    );
  }

  if (params.result && params.result !== "all") {
    values.push(params.result);
    where.push(`g.result = $${values.length}`);
  }

  if (params.status && params.status !== "all") {
    values.push(params.status);
    where.push(`g.status = $${values.length}`);
  }

  if (params.opening && params.opening !== "all") {
    values.push(params.opening);
    const idx = values.length;
    where.push(
      `(g.opening_eco = $${idx} OR trim(split_part(split_part(coalesce(g.opening_name,''), ':', 1), ',', 1)) = $${idx})`
    );
  }

  if (params.color && params.color !== "all" && params.viewerUsernames && params.viewerUsernames.length > 0) {
    values.push(params.viewerUsernames.map((n) => n.toLowerCase()));
    const idx = values.length;
    if (params.color === "white") {
      where.push(`lower(g.white_username) = ANY($${idx}::text[])`);
    } else {
      where.push(`lower(g.black_username) = ANY($${idx}::text[])`);
    }
  }

  return { whereSql: where.join(" AND "), values };
}

export async function countGamesByUser(userId: string): Promise<number> {
  await ensureSchema();
  const pool = getPool();
  const { rows } = await pool.query("SELECT count(*)::int AS count FROM games WHERE user_id = $1", [userId]);
  return Number(rows[0]?.count ?? 0);
}

export async function countGamesByUserForPlatform(
  userId: string,
  platform: Platform,
  searchQuery?: string,
  filters?: {
    result?: GameResult | "all";
    status?: GameStatus | "all";
    color?: "white" | "black" | "all";
    opening?: string;
    viewerUsernames?: string[];
  }
): Promise<number> {
  await ensureSchema();
  const pool = getPool();
  const { whereSql, values } = buildGamesFilterClauses({
    userId,
    platform,
    searchQuery,
    ...filters,
  });
  const { rows } = await pool.query(
    `SELECT count(*)::int AS count FROM games g WHERE ${whereSql}`,
    values
  );
  return Number(rows[0]?.count ?? 0);
}

export async function countGamesByStatusForPlatform(
  userId: string,
  platform: Platform,
  searchQuery?: string,
  filters?: {
    result?: GameResult | "all";
    status?: GameStatus | "all";
    color?: "white" | "black" | "all";
    opening?: string;
    viewerUsernames?: string[];
  }
): Promise<{ pending: number; processing: number; analyzed: number; failed: number }> {
  await ensureSchema();
  const pool = getPool();
  const { whereSql, values } = buildGamesFilterClauses({
    userId,
    platform,
    searchQuery,
    ...filters,
  });
  const { rows } = await pool.query(
    `SELECT status, count(*)::int AS count FROM games g WHERE ${whereSql} GROUP BY status`,
    values
  );
  const out = { pending: 0, processing: 0, analyzed: 0, failed: 0 };
  for (const row of rows) {
    const s = String(row.status) as keyof typeof out;
    if (s in out) out[s] = Number(row.count ?? 0);
  }
  return out;
}

export async function listDistinctPuzzleOpeningsForUser(
  userId: string
): Promise<Array<{ eco: string; name: string; count: number }>> {
  await ensureSchema();
  const pool = getPool();
  const { rows } = await pool.query(
    `SELECT min(coalesce(p.opening_eco, g.opening_eco)) AS eco,
            trim(split_part(split_part(coalesce(p.opening_name, g.opening_name), ':', 1), ',', 1)) AS name,
            count(*)::int AS count
     FROM puzzles p
     JOIN games g ON g.id = p.game_id
     WHERE p.user_id = $1
       AND coalesce(p.opening_name, g.opening_name) IS NOT NULL
       AND length(trim(coalesce(p.opening_name, g.opening_name))) > 0
     GROUP BY trim(split_part(split_part(coalesce(p.opening_name, g.opening_name), ':', 1), ',', 1))
     ORDER BY count DESC
     LIMIT 60`,
    [userId]
  );
  return rows.map((r) => ({
    eco: r.eco ? String(r.eco) : "",
    name: String(r.name),
    count: Number(r.count ?? 0),
  }));
}

export async function listDistinctOpeningsForUser(
  userId: string
): Promise<Array<{ eco: string; name: string; count: number }>> {
  await ensureSchema();
  const pool = getPool();
  const { rows } = await pool.query(
    `SELECT min(opening_eco) AS eco,
            trim(split_part(split_part(opening_name, ':', 1), ',', 1)) AS name,
            count(*)::int AS count
     FROM games
     WHERE user_id = $1 AND opening_eco IS NOT NULL AND opening_name IS NOT NULL
     GROUP BY trim(split_part(split_part(opening_name, ':', 1), ',', 1))
     ORDER BY count DESC
     LIMIT 60`,
    [userId]
  );
  return rows.map((r) => ({
    eco: String(r.eco),
    name: String(r.name),
    count: Number(r.count ?? 0),
  }));
}

export async function countPuzzlesByUser(userId: string): Promise<number> {
  await ensureSchema();
  const pool = getPool();
  const { rows } = await pool.query("SELECT count(*)::int AS count FROM puzzles WHERE user_id = $1", [userId]);
  return Number(rows[0]?.count ?? 0);
}

export async function countChessComGamesForUserAndName(userId: string, username: string): Promise<number> {
  await ensureSchema();
  const pool = getPool();
  const needle = username.trim().toLowerCase();
  const { rows } = await pool.query(
    `SELECT count(*)::int AS count
     FROM games g
     WHERE g.user_id = $1
       AND g.lichess_game_id LIKE 'cc_%'
       AND (lower(g.white_username) = $2 OR lower(g.black_username) = $2)`,
    [userId, needle]
  );
  return Number(rows[0]?.count ?? 0);
}

export async function latestPlayedAtForChessComUser(userId: string, username: string): Promise<string | null> {
  await ensureSchema();
  const pool = getPool();
  const needle = username.trim().toLowerCase();
  const { rows } = await pool.query(
    `SELECT played_at
     FROM games g
     WHERE g.user_id = $1
       AND g.lichess_game_id LIKE 'cc_%'
       AND (lower(g.white_username) = $2 OR lower(g.black_username) = $2)
     ORDER BY played_at DESC, id DESC
     LIMIT 1`,
    [userId, needle]
  );
  return rows[0]?.played_at ? new Date(String(rows[0].played_at)).toISOString() : null;
}

export async function listGamesPage(params: {
  userId: string;
  platform: Platform;
  cursorPlayedAt: string | null;
  limit: number;
  searchQuery?: string;
  result?: GameResult | "all";
  status?: GameStatus | "all";
  color?: "white" | "black" | "all";
  opening?: string;
  viewerUsernames?: string[];
}): Promise<Game[]> {
  await ensureSchema();
  const pool = getPool();
  const { whereSql, values } = buildGamesFilterClauses({
    userId: params.userId,
    platform: params.platform,
    searchQuery: params.searchQuery,
    result: params.result,
    status: params.status,
    color: params.color,
    opening: params.opening,
    viewerUsernames: params.viewerUsernames,
  });

  const whereParts = [whereSql];
  if (params.cursorPlayedAt) {
    const [cursorPlayedAt, cursorId] = params.cursorPlayedAt.split("|");
    if (cursorPlayedAt && cursorId) {
      values.push(cursorPlayedAt);
      const playedAtIdx = values.length;
      values.push(cursorId);
      const idIdx = values.length;
      whereParts.push(
        `(g.played_at < $${playedAtIdx} OR (g.played_at = $${playedAtIdx} AND g.id < $${idIdx}::uuid))`
      );
    } else {
      values.push(params.cursorPlayedAt);
      whereParts.push(`g.played_at < $${values.length}`);
    }
  }
  values.push(params.limit);

  const query = `
    SELECT g.id, g.user_id, g.lichess_game_id, '' AS pgn,
           g.white_username, g.black_username, g.white_rating, g.black_rating,
           g.result, g.played_at, g.time_control, g.status,
           g.opening_eco, g.opening_name, g.white_accuracy, g.black_accuracy,
           g.analysis_summary, g.created_at
    FROM games g
    WHERE ${whereParts.join(" AND ")}
    ORDER BY g.played_at DESC, g.id DESC
    LIMIT $${values.length}
  `;
  const { rows } = await pool.query(query, values);
  return rows.map((row) => mapGame(row as Record<string, unknown>));
}

export async function listAnalyzableGames(params: {
  userId: string;
  platform: Platform;
  limit: number;
  username: string;
  gameIds: string[];
  order?: "newest" | "oldest";
}): Promise<
  Array<
    Pick<
      Game,
      "id" | "user_id" | "pgn" | "white_username" | "black_username" | "status" | "played_at" | "lichess_game_id"
    >
  >
> {
  await ensureSchema();
  const pool = getPool();
  const values: Array<string | number | string[]> = [params.userId];
  const where: string[] = ["g.user_id = $1"];
  const hasSelection = params.gameIds.length > 0;

  if (hasSelection) {
    values.push(params.gameIds);
    where.push(`g.id = ANY($${values.length}::uuid[])`);
  } else {
    where.push("g.status IN ('pending','failed')");
    where.push(platformPredicate(params.platform));
    const normalized = params.username.trim().toLowerCase();
    if (normalized) {
      values.push(normalized);
      where.push(`(lower(g.white_username) = $${values.length} OR lower(g.black_username) = $${values.length})`);
    }
  }

  values.push(params.limit);
  const orderDirection = params.order === "oldest" ? "ASC" : "DESC";
  const { rows } = await pool.query(
    `SELECT g.id, g.user_id, g.pgn, g.white_username, g.black_username, g.status, g.played_at, g.lichess_game_id
     FROM games g
     WHERE ${where.join(" AND ")}
     ORDER BY g.played_at ${orderDirection}, g.id ${orderDirection}
     LIMIT $${values.length}`,
    values
  );

  return rows.map((row) => ({
    id: String(row.id),
    user_id: String(row.user_id),
    pgn: String(row.pgn),
    white_username: String(row.white_username),
    black_username: String(row.black_username),
    status: row.status as GameStatus,
    played_at: new Date(String(row.played_at)).toISOString(),
    lichess_game_id: String(row.lichess_game_id),
  }));
}

export async function updateGameStatusByIds(ids: string[], status: GameStatus): Promise<void> {
  if (ids.length === 0) return;
  await ensureSchema();
  const pool = getPool();
  await pool.query("UPDATE games SET status = $1 WHERE id = ANY($2::uuid[])", [status, ids]);
}

export async function updateGameStatus(gameId: string, status: GameStatus): Promise<void> {
  await updateGameStatusByIds([gameId], status);
}

export async function getGameByIdForUser(gameId: string, userId: string): Promise<Game | null> {
  await ensureSchema();
  const pool = getPool();
  const { rows } = await pool.query("SELECT * FROM games WHERE id = $1 AND user_id = $2 LIMIT 1", [gameId, userId]);
  if (rows.length === 0) return null;
  return mapGame(rows[0] as Record<string, unknown>, true);
}

const ownerHandlesCache = new Map<string, { handles: Set<string>; expiresAt: number }>();

export async function inferPlayerColorForUser(
  userId: string,
  whiteUsername: string,
  blackUsername: string,
  viewerUsernames: string[]
): Promise<"white" | "black" | null> {
  const w = whiteUsername.trim().toLowerCase();
  const b = blackUsername.trim().toLowerCase();
  const normalized = viewerUsernames.map((v) => v.trim().toLowerCase()).filter(Boolean);
  if (normalized.includes(w)) return "white";
  if (normalized.includes(b)) return "black";

  const now = Date.now();
  let cached = ownerHandlesCache.get(userId);
  if (!cached || cached.expiresAt <= now) {
    await ensureSchema();
    const pool = getPool();
    const { rows } = await pool.query(
      `SELECT lower(name) AS handle, count(*)::int AS cnt
       FROM (
         SELECT white_username AS name FROM games WHERE user_id = $1
         UNION ALL
         SELECT black_username AS name FROM games WHERE user_id = $1
       ) t
       GROUP BY 1
       HAVING count(*) >= 3
       ORDER BY cnt DESC
       LIMIT 6`,
      [userId]
    );
    if (ownerHandlesCache.size > 500) ownerHandlesCache.clear();
    cached = {
      handles: new Set(rows.map((r) => String(r.handle))),
      expiresAt: now + 5 * 60 * 1000,
    };
    ownerHandlesCache.set(userId, cached);
  }

  const wHit = cached.handles.has(w);
  const bHit = cached.handles.has(b);
  if (wHit && !bHit) return "white";
  if (bHit && !wHit) return "black";
  return null;
}

export async function insertPuzzle(row: Omit<Puzzle, "id" | "created_at">): Promise<Puzzle> {
  await ensureSchema();
  const pool = getPool();
  const { rows } = await pool.query(
    `INSERT INTO puzzles
      (game_id, user_id, fen, blunder_move, solution_move, solution_san, eval_before, eval_after, eval_best, eval_second_best,
       eval_drop, move_number, player_color, phase, training_kind, opening_eco, opening_name, motifs,
       status, times_seen, times_correct, srs_due_at, srs_ease, last_reviewed_at,
       solution_line_uci, solution_line_san, is_brilliant,
       fsrs_state, fsrs_stability, fsrs_difficulty, fsrs_elapsed_days, fsrs_scheduled_days,
       fsrs_reps, fsrs_lapses, fsrs_learning_steps)
     VALUES
      ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35)
     RETURNING *`,
    [
      row.game_id,
      row.user_id,
      row.fen,
      row.blunder_move,
      row.solution_move,
      row.solution_san,
      row.eval_before,
      row.eval_after,
      row.eval_best,
      row.eval_second_best,
      row.eval_drop,
      row.move_number,
      row.player_color,
      row.phase,
      row.training_kind,
      row.opening_eco ?? null,
      row.opening_name ?? null,
      row.motifs ?? [],
      row.status,
      row.times_seen,
      row.times_correct,
      row.srs_due_at,
      row.srs_ease,
      row.last_reviewed_at,
      row.solution_line_uci,
      row.solution_line_san,
      row.is_brilliant,
      row.fsrs_state ?? 0,
      row.fsrs_stability ?? 0,
      row.fsrs_difficulty ?? 5,
      row.fsrs_elapsed_days ?? 0,
      row.fsrs_scheduled_days ?? 0,
      row.fsrs_reps ?? 0,
      row.fsrs_lapses ?? 0,
      row.fsrs_learning_steps ?? 0,
    ]
  );

  return mapPuzzle(rows[0] as Record<string, unknown>);
}

export async function createCustomPuzzleFromGame(params: {
  userId: string;
  gameId: string;
  fen: string;
  blunderMove: string;
  solutionMove: string;
  solutionSan: string;
  solutionLineUci: string[];
  solutionLineSan: string[];
  evalBefore: number;
  evalAfter: number;
  evalBest: number;
  evalSecondBest: number | null;
  evalDrop: number;
  moveNumber: number;
  playerColor: "white" | "black";
  phase: PuzzlePhase;
  openingEco: string | null;
  openingName: string | null;
  motifs: string[];
}): Promise<Puzzle> {
  return insertPuzzle({
    game_id: params.gameId,
    user_id: params.userId,
    fen: params.fen,
    blunder_move: params.blunderMove,
    solution_move: params.solutionMove,
    solution_san: params.solutionSan,
    solution_line_uci: params.solutionLineUci,
    solution_line_san: params.solutionLineSan,
    is_brilliant: false,
    training_kind: "strict",
    eval_before: params.evalBefore,
    eval_after: params.evalAfter,
    eval_best: params.evalBest,
    eval_second_best: params.evalSecondBest,
    eval_drop: params.evalDrop,
    move_number: params.moveNumber,
    player_color: params.playerColor,
    phase: params.phase,
    opening_eco: params.openingEco,
    opening_name: params.openingName,
    motifs: params.motifs,
    status: "validated",
    times_seen: 0,
    times_correct: 0,
    srs_due_at: null,
    srs_ease: 2.5,
    last_reviewed_at: null,
  });
}

export async function resetPuzzleSrsForUser(userId: string): Promise<number> {
  await ensureSchema();
  const pool = getPool();
  const { rowCount } = await pool.query(
    `UPDATE puzzles
     SET srs_due_at = NULL,
         srs_ease = 2.5,
         times_seen = 0,
         times_correct = 0,
         last_reviewed_at = NULL,
         fsrs_state = 0,
         fsrs_stability = 0,
         fsrs_difficulty = 5,
         fsrs_elapsed_days = 0,
         fsrs_scheduled_days = 0,
         fsrs_reps = 0,
         fsrs_lapses = 0,
         fsrs_learning_steps = 0
     WHERE user_id = $1`,
    [userId]
  );
  return rowCount ?? 0;
}

export interface PuzzleFilterOptions {
  phase?: PuzzlePhase | "all";
  color?: "white" | "black" | "all";
  motif?: string;
  trainingKind?: PuzzleTrainingKind | "all";
  opening?: string;
  minDrop?: number;
}

export async function listDuePuzzlesForUser(
  userId: string,
  limit: number,
  nowIso: string,
  mode: PuzzleTrainingMode = "mixed",
  filters?: PuzzleFilterOptions
): Promise<Puzzle[]> {
  await ensureSchema();
  const pool = getPool();
  const nextRotationIso = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000).toISOString();
  const weakAccuracyThreshold = 0.8;
  const weakDifficultyThreshold = 7.0;
  const accuracyExpr = "coalesce((p.times_correct::float / nullif(p.times_seen, 0)), 0)";
  const baseSelect = `SELECT
       p.*,
       coalesce(p.opening_eco, g.opening_eco) AS opening_eco,
       coalesce(p.opening_name, g.opening_name) AS opening_name,
       g.lichess_game_id AS game_lichess_id,
       g.white_username AS game_white_username,
       g.black_username AS game_black_username,
       g.played_at AS game_played_at,
       g.time_control AS game_time_control,
       g.result AS game_result
     FROM puzzles p
     JOIN games g ON g.id = p.game_id`;

  const extraConditions: string[] = [];
  const params: Array<string | number> = [userId];

  if (filters?.phase && filters.phase !== "all") {
    params.push(filters.phase);
    extraConditions.push(`p.phase = $${params.length}`);
  }
  if (filters?.color && filters.color !== "all") {
    params.push(filters.color);
    extraConditions.push(`p.player_color = $${params.length}`);
  }
  if (filters?.trainingKind && filters.trainingKind !== "all") {
    params.push(filters.trainingKind);
    extraConditions.push(`p.training_kind = $${params.length}`);
  }
  if (filters?.motif && filters.motif !== "all") {
    params.push(filters.motif);
    extraConditions.push(`$${params.length} = ANY(p.motifs)`);
  }
  if (filters?.opening && filters.opening !== "all") {
    params.push(filters.opening);
    extraConditions.push(
      `(coalesce(p.opening_eco, g.opening_eco) = $${params.length} OR trim(split_part(split_part(coalesce(p.opening_name, g.opening_name, ''), ':', 1), ',', 1)) = $${params.length})`
    );
  }
  if (filters?.minDrop && filters.minDrop > 0) {
    params.push(filters.minDrop);
    extraConditions.push(`p.eval_drop >= $${params.length}`);
  }

  const extraSql = extraConditions.length > 0 ? ` AND ${extraConditions.join(" AND ")}` : "";
  let query = "";

  switch (mode) {
    case "review": {
      params.push(nowIso, limit);
      const nowIdx = params.length - 1;
      const limitIdx = params.length;
      query = `${baseSelect}
        WHERE p.user_id = $1
          AND p.times_seen > 0
          AND p.srs_due_at IS NOT NULL
          AND p.srs_due_at <= $${nowIdx}
          ${extraSql}
        ORDER BY p.srs_due_at ASC, p.eval_drop DESC, p.last_reviewed_at ASC NULLS FIRST
        LIMIT $${limitIdx}`;
      break;
    }
    case "new": {
      params.push(limit);
      query = `${baseSelect}
        WHERE p.user_id = $1
          AND p.times_seen = 0
          ${extraSql}
        ORDER BY p.created_at DESC, p.eval_drop DESC
        LIMIT $${params.length}`;
      break;
    }
    case "weak": {
      params.push(nextRotationIso, weakAccuracyThreshold, weakDifficultyThreshold, limit);
      const rotIdx = params.length - 3;
      const accIdx = params.length - 2;
      const diffIdx = params.length - 1;
      const wLimitIdx = params.length;
      query = `${baseSelect}
        WHERE p.user_id = $1
          AND p.times_seen > 0
          AND (p.srs_due_at IS NULL OR p.srs_due_at < $${rotIdx}::timestamptz)
          AND (${accuracyExpr} < $${accIdx} OR p.fsrs_difficulty >= $${diffIdx} OR p.fsrs_lapses > 0)
          ${extraSql}
        ORDER BY ${accuracyExpr} ASC, p.fsrs_lapses DESC, p.fsrs_difficulty DESC, p.last_reviewed_at DESC NULLS LAST, p.eval_drop DESC
        LIMIT $${wLimitIdx}`;
      break;
    }
    case "mixed":
    default: {
      params.push(nowIso, nextRotationIso, weakAccuracyThreshold, weakDifficultyThreshold, limit);
      const mNowIdx = params.length - 4;
      const mRotIdx = params.length - 3;
      const mAccIdx = params.length - 2;
      const mDiffIdx = params.length - 1;
      const mLimitIdx = params.length;
      query = `${baseSelect}
        WHERE p.user_id = $1
          AND (p.times_seen = 0 OR p.srs_due_at IS NULL OR p.srs_due_at < $${mRotIdx}::timestamptz)
          ${extraSql}
        ORDER BY
          CASE
            WHEN p.times_seen > 0 AND p.srs_due_at IS NOT NULL AND p.srs_due_at <= $${mNowIdx} THEN 0
            WHEN p.times_seen > 0 AND (${accuracyExpr} < $${mAccIdx} OR p.fsrs_lapses > 0 OR p.fsrs_difficulty >= $${mDiffIdx}) THEN 1
            WHEN p.times_seen = 0 THEN 2
            ELSE 3
          END ASC,
          CASE
            WHEN p.times_seen > 0 AND p.srs_due_at IS NOT NULL AND p.srs_due_at <= $${mNowIdx} THEN p.srs_due_at
            ELSE NULL
          END ASC NULLS LAST,
          CASE
            WHEN p.times_seen > 0 THEN ${accuracyExpr}
            ELSE NULL
          END ASC NULLS LAST,
          CASE
            WHEN p.times_seen = 0 THEN p.created_at
            ELSE NULL
          END DESC NULLS LAST,
          p.eval_drop DESC,
          p.created_at DESC
        LIMIT $${mLimitIdx}`;
      break;
    }
  }

  const { rows } = await pool.query(query, params);
  return rows.map((row) => mapPuzzle(row as Record<string, unknown>, true));
}

export async function getPuzzleProgressStatsForUser(
  userId: string,
  nowIso: string
): Promise<PuzzleProgressStats> {
  await ensureSchema();
  const pool = getPool();
  const { rows } = await pool.query(
    `SELECT
       count(*)::int AS total,
       count(*) FILTER (WHERE times_seen > 0 AND srs_due_at IS NOT NULL AND srs_due_at <= $2)::int AS due_now,
       count(*) FILTER (WHERE times_seen = 0)::int AS unseen,
       count(*) FILTER (
         WHERE times_seen > 0
           AND (srs_due_at IS NULL OR (fsrs_scheduled_days < 30 AND srs_due_at < ($2::timestamptz + interval '30 days')))
       )::int AS learning,
       count(*) FILTER (WHERE fsrs_scheduled_days >= 30 OR srs_due_at >= ($2::timestamptz + interval '30 days'))::int AS mastered,
       count(*) FILTER (WHERE times_seen > 0)::int AS reviewed,
       coalesce(sum(times_seen), 0)::int AS total_attempts,
       coalesce(sum(times_correct), 0)::int AS total_correct
     FROM puzzles
     WHERE user_id = $1`,
    [userId, nowIso]
  );
  const row = (rows[0] ?? {}) as Record<string, unknown>;
  const totalAttempts = Number(row.total_attempts ?? 0);
  const totalCorrect = Number(row.total_correct ?? 0);

  return {
    total: Number(row.total ?? 0),
    due_now: Number(row.due_now ?? 0),
    unseen: Number(row.unseen ?? 0),
    learning: Number(row.learning ?? 0),
    mastered: Number(row.mastered ?? 0),
    reviewed: Number(row.reviewed ?? 0),
    total_attempts: totalAttempts,
    total_correct: totalCorrect,
    accuracy: totalAttempts > 0 ? totalCorrect / totalAttempts : 0,
  };
}

export async function applyPuzzleSrsRating(
  userId: string,
  puzzleId: string,
  choice: FsrsRatingChoice,
  options?: { revealed?: boolean; mistakes?: number; timeSpentMs?: number }
): Promise<boolean> {
  await ensureSchema();
  const pool = getPool();
  const { rows } = await pool.query(
    `SELECT times_seen, times_correct, srs_due_at, srs_ease, last_reviewed_at,
            fsrs_state, fsrs_stability, fsrs_difficulty, fsrs_elapsed_days,
            fsrs_scheduled_days, fsrs_reps, fsrs_lapses, fsrs_learning_steps
     FROM puzzles WHERE id = $1 AND user_id = $2`,
    [puzzleId, userId]
  );
  if (!rows.length) return false;

  const p = rows[0] as Record<string, unknown>;
  const next = computeNextFsrsState(
    {
      times_seen: Number(p.times_seen ?? 0),
      times_correct: Number(p.times_correct ?? 0),
      srs_due_at: p.srs_due_at ? String(p.srs_due_at) : null,
      srs_ease: Number(p.srs_ease ?? 2.5),
      last_reviewed_at: p.last_reviewed_at ? String(p.last_reviewed_at) : null,
      fsrs_state: Number(p.fsrs_state ?? 0),
      fsrs_stability: Number(p.fsrs_stability ?? 0),
      fsrs_difficulty: Number(p.fsrs_difficulty ?? 5),
      fsrs_elapsed_days: Number(p.fsrs_elapsed_days ?? 0),
      fsrs_scheduled_days: Number(p.fsrs_scheduled_days ?? 0),
      fsrs_reps: Number(p.fsrs_reps ?? 0),
      fsrs_lapses: Number(p.fsrs_lapses ?? 0),
      fsrs_learning_steps: Number(p.fsrs_learning_steps ?? 0),
    },
    choice,
    { revealed: options?.revealed, mistakes: options?.mistakes }
  );

  const { rowCount } = await pool.query(
    `UPDATE puzzles
     SET times_seen = times_seen + 1,
         times_correct = times_correct + $1,
         srs_ease = $2,
         srs_due_at = $3,
         last_reviewed_at = now(),
         fsrs_state = $4,
         fsrs_stability = $5,
         fsrs_difficulty = $6,
         fsrs_elapsed_days = $7,
         fsrs_scheduled_days = $8,
         fsrs_reps = $9,
         fsrs_lapses = $10,
         fsrs_learning_steps = $11
     WHERE id = $12 AND user_id = $13`,
    [
      next.earnedCorrect,
      next.srs_ease,
      next.srs_due_at,
      next.fields.fsrs_state,
      next.fields.fsrs_stability,
      next.fields.fsrs_difficulty,
      next.fields.fsrs_elapsed_days,
      next.fields.fsrs_scheduled_days,
      next.fields.fsrs_reps,
      next.fields.fsrs_lapses,
      next.fields.fsrs_learning_steps,
      puzzleId,
      userId,
    ]
  );

  if ((rowCount ?? 0) > 0) {
    await pool.query(
      `INSERT INTO training_logs (user_id, kind, item_id, rating, correct, time_spent_ms)
       VALUES ($1, 'puzzle', $2, $3, $4, $5)`,
      [
        userId,
        puzzleId,
        choiceToNumericRating(choice),
        next.earnedCorrect > 0,
        options?.timeSpentMs ?? null,
      ]
    );
    return true;
  }
  return false;
}

export async function getImportCooldownRemainingMs(
  userId: string,
  platform: SyncPlatform,
  username: string,
  cooldownMs: number
): Promise<number> {
  await ensureSchema();
  const pool = getPool();
  const normalized = username.trim().toLowerCase();
  const { rows } = await pool.query(
    `SELECT last_synced_at
     FROM import_sync_cooldowns
     WHERE user_id = $1 AND platform = $2 AND username = $3
     LIMIT 1`,
    [userId, platform, normalized]
  );

  const last = rows[0]?.last_synced_at ? new Date(String(rows[0].last_synced_at)).getTime() : 0;
  if (!last) return 0;
  return Math.max(0, cooldownMs - (Date.now() - last));
}

export async function markImportSyncedNow(
  userId: string,
  platform: SyncPlatform,
  username: string
): Promise<void> {
  await ensureSchema();
  const pool = getPool();
  const normalized = username.trim().toLowerCase();
  await pool.query(
    `INSERT INTO import_sync_cooldowns (user_id, platform, username, last_synced_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (user_id, platform, username)
     DO UPDATE SET last_synced_at = now()`,
    [userId, platform, normalized]
  );
}
