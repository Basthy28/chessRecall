// ============================================================
// Chess Recall — Core TypeScript Interfaces
// ============================================================

export type GameResult = "win" | "loss" | "draw";
export type GameStatus = "pending" | "processing" | "analyzed" | "failed";
export type PuzzlePhase = "opening" | "middlegame" | "endgame";
export type PuzzleStatus = "pending" | "validated" | "rejected";
export type PuzzleTrainingKind = "strict" | "practice";
export type PuzzleTrainingMode = "mixed" | "review" | "new" | "weak";
export type FsrsRatingChoice = "again" | "hard" | "good" | "easy";
export type SrsRating = 1 | 2 | 3 | 4 | 5;

export type MoveClassification =
  | "book"
  | "brilliant"
  | "great"
  | "best"
  | "excellent"
  | "good"
  | "inaccuracy"
  | "mistake"
  | "blunder"
  | "miss";

export interface FsrsFields {
  fsrs_state: number;
  fsrs_stability: number;
  fsrs_difficulty: number;
  fsrs_elapsed_days: number;
  fsrs_scheduled_days: number;
  fsrs_reps: number;
  fsrs_lapses: number;
  fsrs_learning_steps: number;
}

export interface User {
  id: string;
  lichess_username: string;
  lichess_rating: number | null;
  created_at: string;
  last_synced_at: string | null;
}

export interface GameClassificationCounts {
  brilliant: number;
  great: number;
  best: number;
  excellent: number;
  good: number;
  inaccuracy: number;
  mistake: number;
  blunder: number;
  miss: number;
  book: number;
}

export interface GameAnalysisSummary {
  whiteAccuracy: number;
  blackAccuracy: number;
  whiteCounts: GameClassificationCounts;
  blackCounts: GameClassificationCounts;
  totalMoves: number;
}

export interface StoredMoveAnnotation {
  ply: number;
  san: string;
  uci: string;
  turn: "w" | "b";
  scoreWhite: number;
  bestUci?: string;
  bestSan?: string;
  secondScoreWhite?: number;
  classification: MoveClassification;
  accuracy: number;
}

export interface Game {
  id: string;
  user_id: string;
  lichess_game_id: string;
  pgn: string;
  white_username: string;
  black_username: string;
  white_rating: number | null;
  black_rating: number | null;
  result: GameResult;
  played_at: string;
  time_control: string;
  status: GameStatus;
  opening_eco?: string | null;
  opening_name?: string | null;
  white_accuracy?: number | null;
  black_accuracy?: number | null;
  analysis_summary?: GameAnalysisSummary | null;
  annotations_json?: StoredMoveAnnotation[] | null;
  created_at: string;
}

export interface Puzzle {
  id: string;
  game_id: string;
  user_id: string;

  fen: string;
  blunder_move: string;
  solution_move: string;
  solution_san: string;
  solution_line_uci: string[];
  solution_line_san: string[];
  is_brilliant: boolean;
  training_kind: PuzzleTrainingKind;

  eval_before: number;
  eval_after: number;
  eval_best: number;
  eval_second_best: number | null;
  eval_drop: number;
  move_number: number;
  player_color: "white" | "black";
  phase: PuzzlePhase;

  opening_eco?: string | null;
  opening_name?: string | null;
  motifs?: string[];

  status: PuzzleStatus;
  times_seen: number;
  times_correct: number;
  srs_due_at: string | null;
  srs_ease: number;
  last_reviewed_at: string | null;

  fsrs_state?: number;
  fsrs_stability?: number;
  fsrs_difficulty?: number;
  fsrs_elapsed_days?: number;
  fsrs_scheduled_days?: number;
  fsrs_reps?: number;
  fsrs_lapses?: number;
  fsrs_learning_steps?: number;
  fsrs_previews?: Record<FsrsRatingChoice, string>;

  game_lichess_id?: string | null;
  game_white_username?: string | null;
  game_black_username?: string | null;
  game_played_at?: string | null;
  game_time_control?: string | null;
  game_result?: GameResult | null;

  created_at: string;
}

export interface PuzzleProgressStats {
  total: number;
  due_now: number;
  unseen: number;
  learning: number;
  mastered: number;
  reviewed: number;
  total_attempts: number;
  total_correct: number;
  accuracy: number;
}

export interface MoveAnnotation {
  id: string;
  game_id: string;
  user_id: string;
  ply: number;
  move_uci: string;
  move_san: string;
  fen_before: string;
  eval_best_cp: number;
  eval_played_cp: number;
  win_before: number;
  win_after: number;
  classification: MoveClassification;
  is_miss: boolean;
  depth: number;
  created_at: string;
}

export interface Repertoire {
  id: string;
  user_id: string;
  name: string;
  color: "white" | "black";
  description: string;
  source: "custom" | "pgn" | "lichess-study" | "curated";
  total_positions?: number;
  trainable_moves?: number;
  due_count?: number;
  new_count?: number;
  mastered_count?: number;
  created_at: string;
  updated_at: string;
}

export interface RepertoireNode {
  id: string;
  repertoire_id: string;
  user_id: string;
  parent_id: string | null;
  fen: string;
  parent_fen: string;
  move_uci: string;
  move_san: string;
  ply: number;
  is_user_move: boolean;
  comment: string;
  nag: string | null;
  opening_eco: string | null;
  opening_name: string | null;
  times_seen: number;
  times_correct: number;
  srs_due_at: string | null;
  last_reviewed_at: string | null;
  fsrs_state: number;
  fsrs_stability: number;
  fsrs_difficulty: number;
  fsrs_elapsed_days: number;
  fsrs_scheduled_days: number;
  fsrs_reps: number;
  fsrs_lapses: number;
  fsrs_learning_steps: number;
  fsrs_previews?: Record<FsrsRatingChoice, string>;
}

export interface RepertoireTrainCard {
  node: RepertoireNode;
  repertoire_name: string;
  repertoire_color: "white" | "black";
  line_moves: Array<{ move_uci: string; move_san: string; fen: string; ply: number; comment: string }>;
}

export interface RepertoireLineDrillStep {
  node: RepertoireNode;
  fenBefore: string;
}

export interface RepertoireLineDrill {
  id: string;
  repertoire_id: string;
  repertoire_name: string;
  repertoire_color: "white" | "black";
  opening_name: string | null;
  due_user_moves: number;
  steps: RepertoireLineDrillStep[];
}

export interface HabitWarning {
  ply: number;
  moveSan: string;
  moveUci: string;
  games: number;
  winRate: number;
  suggestedSan?: string;
  reason: string;
}

export type TimeControlCategory = "all" | "bullet" | "blitz" | "rapid";

export interface OpeningLeak {
  repertoire_id: string;
  repertoire_name: string;
  repertoire_color: "white" | "black";
  game_id: string;
  played_at: string;
  opponent: string;
  game_result: GameResult;
  ply: number;
  move_number: number;
  fen: string;
  expected_uci: string;
  expected_san: string;
  played_uci: string;
  played_san: string;
  opening_name: string | null;
}

export interface OpeningMistakeItem {
  puzzle_id: string;
  game_id: string;
  fen: string;
  blunder_move: string;
  blunder_san: string;
  solution_move: string;
  solution_san: string;
  eval_drop: number;
  is_mate?: boolean;
  move_number: number;
  ply: number;
  player_color: "white" | "black";
  opening_eco: string | null;
  opening_name: string | null;
  opening_family: string;
  opponent: string;
  game_result: GameResult;
  played_at: string;
  times_seen: number;
  times_correct: number;
  fix_pgn: string | null;
}

export interface ExplorerMoveStat {
  uci: string;
  san: string;
  white: number;
  draws: number;
  black: number;
  total: number;
  averageRating?: number;
  opening?: { eco: string; name: string } | null;
}

export interface ExplorerResponse {
  fen: string;
  opening: { eco: string; name: string } | null;
  lichess: {
    white: number;
    draws: number;
    black: number;
    moves: ExplorerMoveStat[];
  };
  userGames: {
    total: number;
    wins: number;
    draws: number;
    losses: number;
    moves: Array<{
      uci: string;
      san: string;
      games: number;
      wins: number;
      draws: number;
      losses: number;
    }>;
  };
}

export interface InsightsData {
  summary: {
    totalGames: number;
    analyzedGames: number;
    wins: number;
    draws: number;
    losses: number;
    avgAccuracy: number | null;
    totalPuzzles: number;
    puzzlesDue: number;
    puzzlesUnseen?: number;
    puzzlesMastered: number;
    repertoireDue: number;
    repertoireMastered: number;
    streakDays: number;
    reviewedToday: number;
    whiteStats?: { games: number; wins: number; draws: number; losses: number; avgAccuracy: number | null };
    blackStats?: { games: number; wins: number; draws: number; losses: number; avgAccuracy: number | null };
  };
  openings: Array<{
    eco: string;
    name: string;
    color: "white" | "black" | "mixed";
    games: number;
    wins: number;
    draws: number;
    losses: number;
    avgAccuracy: number | null;
    puzzlesCount: number;
    avgEvalDrop: number | null;
  }>;
  phases: Array<{
    phase: PuzzlePhase;
    puzzles: number;
    avgDrop: number;
    accuracy: number;
  }>;
  motifs: Array<{
    motif: string;
    count: number;
    accuracy: number;
  }>;
  activityHeatmap: Array<{
    date: string;
    count: number;
    correct: number;
  }>;
  forecast: Array<{
    dayOffset: number;
    label: string;
    puzzlesDue: number;
    repertoireDue: number;
  }>;
  timeTrouble: {
    lowClockBlunders: number;
    normalClockBlunders: number;
  };
  ratingHistory?: Array<{
    date: string;
    rating: number;
    games: number;
  }>;
  timeControl?: TimeControlCategory;
}

export interface LichessGame {
  id: string;
  rated: boolean;
  variant: { key: string };
  speed: string;
  perf: string;
  createdAt: number;
  lastMoveAt: number;
  status: string;
  players: {
    white: { user?: { name: string; id?: string }; rating: number };
    black: { user?: { name: string; id?: string }; rating: number };
  };
  winner?: "white" | "black";
  pgn: string;
  clock?: { initial: number; increment: number };
}

export interface AnalyzeGameJobData {
  gameId: string;
  userId: string;
  pgn: string;
  playerColor: "white" | "black";
}

export interface AnalyzeGameJobResult {
  gameId: string;
  puzzlesFound: number;
  puzzlesValidated: number;
}

export interface PuzzleValidatorConfig {
  minEvalDrop: number;
  minSolutionGap: number;
  analysisDepth: number;
  multiPv: number;
}

export const DEFAULT_VALIDATOR_CONFIG: PuzzleValidatorConfig = {
  minEvalDrop: 180,
  minSolutionGap: 120,
  analysisDepth: 22,
  multiPv: 3,
};
