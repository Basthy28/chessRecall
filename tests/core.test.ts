import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { computeNextFsrsState, previewFsrsIntervals } from "../src/lib/fsrs";
import { detectPuzzleMotifs } from "../src/lib/motifs";
import { MAX_PGN_CHARS, flattenPgnTree, parsePgnTree } from "../src/lib/pgnParser";
import { computePhaseAccuracy, findAdjacentReviewError, hydrateSnapshotsFromAnnotations } from "../src/lib/reviewHydration";
import {
  buildRepertoireLineDrillsFromNodes,
  classifyTimeControl,
  evaluateOpeningHabit,
  formatEvalDropLabel,
} from "../src/lib/repertoireDrills";
import { soundForMove } from "../src/lib/preferences";
import type { RepertoireNode, StoredMoveAnnotation } from "../src/types";

describe("hydrateSnapshotsFromAnnotations", () => {
  it("maps post-move evals to positions[i+1] and pre-move topMove/secondScore to positions[i]", () => {
    const positions = ["fen0", "fen1", "fen2"];
    const cached: StoredMoveAnnotation[] = [
      {
        ply: 1,
        san: "e4",
        uci: "e2e4",
        turn: "w",
        scoreWhite: 35,
        bestUci: "e2e4",
        secondScoreWhite: 18,
        classification: "best",
        accuracy: 100,
      },
      {
        ply: 2,
        san: "c5",
        uci: "c7c5",
        turn: "b",
        scoreWhite: 22,
        bestUci: "e7e5",
        secondScoreWhite: 30,
        classification: "excellent",
        accuracy: 96,
      },
    ];

    const { snapshots, moves } = hydrateSnapshotsFromAnnotations(positions, cached);
    assert.equal(moves.length, 2);
    assert.equal(snapshots[0].score, 20);
    assert.equal(snapshots[0].topMove, "e2e4");
    assert.equal(snapshots[0].secondScore, 18);

    assert.equal(snapshots[1].score, 35);
    assert.equal(snapshots[1].topMove, "e7e5");
    assert.equal(snapshots[1].secondScore, 30);

    assert.equal(snapshots[2].score, 22);
    assert.equal(snapshots[2].topMove, undefined);
  });

  it("computes phase accuracy separately across opening, middlegame, and endgame", () => {
    const startFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const endgameFen = "4k3/8/8/8/8/8/4Q3/4K3 w - - 0 1";
    const analyses = [
      { ply: 1, san: "e4", turn: "w" as const, classification: "best" as const, accuracy: 98 },
      { ply: 26, san: "Nf3", turn: "b" as const, classification: "good" as const, accuracy: 82 },
      { ply: 50, san: "Qe7+", turn: "b" as const, classification: "mistake" as const, accuracy: 60 },
    ];
    const positions = Array.from({ length: 50 }, (_, idx) => (idx === 49 ? endgameFen : startFen));
    const phases = computePhaseAccuracy(analyses, positions);
    assert.equal(phases.opening.white, 98);
    assert.equal(phases.middlegame.black, 82);
    assert.equal(phases.endgame.black, 60);
  });
});

describe("FSRS scheduler & SM-2 migration", () => {
  it("schedules longer intervals for easy than again and preserves reasonable difficulty", () => {
    const unseen = { times_seen: 0, times_correct: 0, srs_due_at: null, srs_ease: 2.5 };
    const good = computeNextFsrsState(unseen, "good");
    const easy = computeNextFsrsState(unseen, "easy");
    const again = computeNextFsrsState(unseen, "again");

    assert.ok(new Date(easy.srs_due_at).getTime() >= new Date(good.srs_due_at).getTime());
    assert.ok(new Date(good.srs_due_at).getTime() >= new Date(again.srs_due_at).getTime());
    assert.equal(good.earnedCorrect, 1);
    assert.equal(again.earnedCorrect, 0);
    assert.ok(good.fields.fsrs_difficulty < 7);
  });

  it("forces revealed puzzles to 'again' grade and pushes repeated lapses past weak difficulty >= 7", () => {
    const row = { times_seen: 1, times_correct: 1, srs_due_at: new Date().toISOString(), srs_ease: 2.5 };
    const res = computeNextFsrsState(row, "easy", { revealed: true });
    assert.equal(res.earnedCorrect, 0);
    const previews = previewFsrsIntervals(row);
    assert.ok(previews.again.length > 0 && previews.easy.length > 0);

    let state = computeNextFsrsState({ times_seen: 0, times_correct: 0, srs_due_at: null, srs_ease: 2.5 }, "easy");
    for (let i = 0; i < 3; i++) {
      state = computeNextFsrsState(
        { times_seen: i + 1, times_correct: 1, srs_due_at: state.srs_due_at, ...state.fields },
        "again"
      );
    }
    assert.ok(state.fields.fsrs_difficulty >= 7);
    assert.ok(state.fields.fsrs_lapses >= 1);
  });
});

describe("detectPuzzleMotifs perspective consistency", () => {
  it("detects missed-win when side to move had >= +250cp advantage and defensive-resource when losing", () => {
    const fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
    const winningBlack = detectPuzzleMotifs({
      fen,
      solutionMove: "e7e5",
      evalBefore: 350,
      phase: "middlegame",
    });
    assert.ok(winningBlack.includes("missed-win"));
    assert.ok(!winningBlack.includes("defensive-resource"));

    const defendingBlack = detectPuzzleMotifs({
      fen,
      solutionMove: "e7e5",
      evalBefore: -220,
      phase: "middlegame",
    });
    assert.ok(defendingBlack.includes("defensive-resource"));
    assert.ok(!defendingBlack.includes("missed-win"));
  });
});

describe("parsePgnTree validation & limits", () => {
  it("parses variations and enforces max size and valid FEN header", () => {
    const games = parsePgnTree("1. e4 e5 (1... c5 2. Nf3) 2. Nf3 *");
    assert.equal(games.length, 1);
    const flat = flattenPgnTree(games[0].root, "white");
    assert.equal(flat.length, 5);

    assert.throws(() => parsePgnTree('[FEN "not-a-valid-fen"]\n1. e4 *'));
    assert.throws(() => parsePgnTree("e4 ".repeat(Math.ceil(MAX_PGN_CHARS / 2))));
  });
});

describe("repertoireDrills, time controls, and habit detection", () => {
  it("classifies standard time_control formats into bullet, blitz, and rapid", () => {
    assert.equal(classifyTimeControl("60"), "bullet");
    assert.equal(classifyTimeControl("180"), "blitz");
    assert.equal(classifyTimeControl("180+2"), "blitz");
    assert.equal(classifyTimeControl("300+5"), "blitz");
    assert.equal(classifyTimeControl("600"), "rapid");
    assert.equal(classifyTimeControl("1800"), "rapid");
    assert.equal(classifyTimeControl("1/1209600"), null);
  });

  it("extracts full-line drills and filters by due user nodes", () => {
    const start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const f1 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1";
    const f2 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2";
    const f3 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2";
    const baseNode = {
      repertoire_id: "rep1",
      user_id: "u1",
      parent_id: null,
      comment: "",
      nag: null,
      opening_eco: "C20",
      opening_name: "King's Pawn",
      last_reviewed_at: null,
      fsrs_state: 0,
      fsrs_stability: 0,
      fsrs_difficulty: 5,
      fsrs_elapsed_days: 0,
      fsrs_scheduled_days: 0,
      fsrs_reps: 0,
      fsrs_lapses: 0,
      fsrs_learning_steps: 0,
    };

    const nodes: RepertoireNode[] = [
      { ...baseNode, id: "n1", fen: f1, parent_fen: start, move_uci: "e2e4", move_san: "e4", ply: 1, is_user_move: true, times_seen: 2, times_correct: 2, srs_due_at: new Date(Date.now() + 86_400_000).toISOString() },
      { ...baseNode, id: "n2", fen: f2, parent_fen: f1, move_uci: "e7e5", move_san: "e5", ply: 2, is_user_move: false, times_seen: 0, times_correct: 0, srs_due_at: null },
      { ...baseNode, id: "n3", fen: f3, parent_fen: f2, move_uci: "g1f3", move_san: "Nf3", ply: 3, is_user_move: true, times_seen: 0, times_correct: 0, srs_due_at: null },
    ];

    const dueLines = buildRepertoireLineDrillsFromNodes({
      repertoire: { id: "rep1", name: "King Pawn", color: "white" },
      nodes,
      mode: "due",
    });
    assert.equal(dueLines.length, 1);
    assert.equal(dueLines[0].steps.length, 3);
    assert.equal(dueLines[0].due_user_moves, 1);
  });

  it("flags recurring opening blunders and low-winrate branches", () => {
    const blunderHabit = evaluateOpeningHabit({
      ply: 5,
      moveSan: "Qh5",
      moveUci: "d1h5",
      games: 3,
      winRate: 50,
      blunder: { solutionSan: "Nf3", drop: 240 },
    });
    assert.ok(blunderHabit);
    assert.equal(blunderHabit?.suggestedSan, "Nf3");

    const wrHabit = evaluateOpeningHabit({
      ply: 3,
      moveSan: "b3",
      moveUci: "b2b3",
      games: 10,
      winRate: 30,
    });
    assert.ok(wrHabit);

    const healthy = evaluateOpeningHabit({
      ply: 3,
      moveSan: "Nf3",
      moveUci: "g1f3",
      games: 12,
      winRate: 58,
    });
    assert.equal(healthy, null);
  });

  it("maps move metadata properly to chess sound types including castle and check", () => {
    assert.equal(soundForMove({ san: "O-O", flags: "k" }, false), "castle");
    assert.equal(soundForMove({ san: "Nxf7+", captured: "p" }, true), "check");
    assert.equal(soundForMove({ san: "exd5", captured: "p" }, false), "capture");
    assert.equal(soundForMove({ san: "e4", flags: "b" }, false), "move");
  });

  it("formats mate drops distinctly from regular centipawn losses", () => {
    assert.equal(formatEvalDropLabel(1200, true), "Mate");
    assert.equal(formatEvalDropLabel(99990, false), "Mate");
    assert.equal(formatEvalDropLabel(345, false), "-3.45p");
  });

  it("filters review error navigation strictly to the viewer's own color when known", () => {
    const sampleMoves = [
      { ply: 23, turn: "w" as const, classification: "blunder" },
      { ply: 24, turn: "b" as const, classification: "mistake" },
      { ply: 31, turn: "w" as const, classification: "mistake" },
      { ply: 34, turn: "b" as const, classification: "blunder" },
    ];
    assert.equal(findAdjacentReviewError(sampleMoves, 0, 1, "black")?.ply, 24);
    assert.equal(findAdjacentReviewError(sampleMoves, 24, 1, "black")?.ply, 34);
    assert.equal(findAdjacentReviewError(sampleMoves, 34, 1, "black"), null);
    assert.equal(findAdjacentReviewError(sampleMoves, 24, -1, "black"), null);
    assert.equal(findAdjacentReviewError(sampleMoves, 0, 1, "white")?.ply, 23);
    assert.equal(findAdjacentReviewError(sampleMoves, 0, 1, null)?.ply, 23);
  });

  it("assigns isUserMove using the FEN side-to-move for Black-to-move custom PGNs", () => {
    const blackFirst = parsePgnTree('[FEN "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"]\n1... e5 2. Nf3 *');
    const flatBlack = flattenPgnTree(blackFirst[0].root, "black");
    assert.equal(flatBlack[0].isUserMove, true);
    assert.equal(flatBlack[1].isUserMove, false);
  });
});
