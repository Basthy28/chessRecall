import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { computeNextFsrsState, previewFsrsIntervals } from "../src/lib/fsrs";
import { detectPuzzleMotifs } from "../src/lib/motifs";
import { MAX_PGN_CHARS, flattenPgnTree, parsePgnTree } from "../src/lib/pgnParser";
import { hydrateSnapshotsFromAnnotations } from "../src/lib/reviewHydration";
import type { StoredMoveAnnotation } from "../src/types";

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
