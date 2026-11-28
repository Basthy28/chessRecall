"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Chess, type Square } from "chess.js";
import type { Key } from "chessground/types";
import type { DrawShape } from "chessground/draw";
import { BookmarkPlus, Check, RotateCw } from "lucide-react";
import ChessBoard, { type MoveAnnotationOverlay } from "@/components/board/ChessBoard";
import MoveTree, { type UnifiedNode } from "@/components/training/MoveTree";
import OpeningExplorer from "@/components/chess/OpeningExplorer";
import { LIVE_ANALYSIS_DEPTH, useLiveAnalysis } from "@/hooks/useLiveAnalysis";
import { useGameAnalysis } from "@/hooks/useGameAnalysis";
import { lookupOpening, type OpeningInfo } from "@/lib/ecoBook";
import { inferPlatformFromGameId } from "@/lib/linkedAccounts";
import { playChessSound, soundForMove, usePreferences } from "@/lib/preferences";
import { classifyReviewedMove, type PositionEvaluationSnapshot } from "@/lib/reviewReporter";
import { findAdjacentReviewError, isReviewErrorClassification, viewerTurnForColor } from "@/lib/reviewHydration";
import { getClientAuthHeaders } from "@/lib/supabase";
import {
  ClassificationIcon,
  EvalBar,
  EvalGraph,
  PlayerAvatar,
  PlayerChip,
  formatClock,
  formatEval,
  parseInitialClockSeconds,
} from "@/components/training/games/reviewUi";
import type { GameAnalysisSummary, StoredMoveAnnotation } from "@/types";

export interface LiveReviewResponse {
  game: {
    id: string;
    lichessGameId?: string;
    white: string;
    black: string;
    whiteRating: number | null;
    blackRating: number | null;
    timeControl: string | null;
    playedAt: string;
    result: "win" | "loss" | "draw";
    status: "pending" | "processing" | "analyzed" | "failed";
    playerColor?: "white" | "black" | null;
    openingEco?: string | null;
    openingName?: string | null;
    whiteAccuracy?: number | null;
    blackAccuracy?: number | null;
    analysisSummary?: GameAnalysisSummary | null;
  };
  positions: string[];
  moves: Array<{
    ply: number;
    san: string;
    from: string;
    to: string;
    promotion?: string;
    timeSpentMs: number | null;
  }>;
  cachedAnnotations?: StoredMoveAnnotation[] | null;
  error?: string;
}

const MIN_CLASSIFY_DEPTH = LIVE_ANALYSIS_DEPTH;

const CLASSIFICATION_COLOR: Record<string, string> = {
  brilliant: "#1baca6",
  great: "#5c8fe0",
  best: "#81b64c",
  excellent: "#96bc4b",
  good: "#5cb85c",
  inaccuracy: "#e8b84b",
  mistake: "#e8802a",
  blunder: "#f05149",
  miss: "#f05149",
  book: "#b09f87",
};

const CLASSIFICATION_LABEL: Record<string, string> = {
  brilliant: "Brilliant !!",
  great: "Critical !",
  best: "Best",
  excellent: "Excellent",
  good: "Okay",
  inaccuracy: "Inaccuracy ?!",
  mistake: "Mistake ?",
  blunder: "Blunder ??",
  miss: "Missed win",
  book: "Theory",
};

const NavFirst = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="11 17 6 12 11 7" />
    <polyline points="18 17 13 12 18 7" />
  </svg>
);
const NavPrev = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="15 18 9 12 15 6" />
  </svg>
);
const NavNext = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="9 18 15 12 9 6" />
  </svg>
);
const NavLast = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="13 17 18 12 13 7" />
    <polyline points="6 17 11 12 6 7" />
  </svg>
);

export default function ReviewView({
  review,
  reviewIndex,
  setReviewIndex,
  initialSidebarTab,
  preferredViewerColor,
  onClose,
}: {
  review: LiveReviewResponse;
  reviewIndex: number;
  setReviewIndex: React.Dispatch<React.SetStateAction<number>>;
  initialSidebarTab?: "engine" | "report" | "explorer";
  preferredViewerColor?: "white" | "black" | null;
  onClose: () => void;
}) {
  const [prefs] = usePreferences();
  const [windowWidth, setWindowWidth] = useState(1280);
  const effectiveViewerColor = review.game.playerColor ?? preferredViewerColor ?? null;
  const [orientation, setOrientation] = useState<"white" | "black">(
    effectiveViewerColor === "black" ? "black" : "white"
  );

  const initialTree = useMemo(() => {
    const root: UnifiedNode = {
      uci: "",
      san: "",
      fen: review.positions[0],
      ply: 0,
      timeSpentMs: null,
      children: [],
    };
    let curr = root;
    for (let i = 0; i < review.moves.length; i++) {
      const rm = review.moves[i];
      const uci = rm.from + rm.to + (rm.promotion ?? "");
      const child: UnifiedNode = {
        uci,
        san: rm.san,
        fen: review.positions[i + 1],
        ply: rm.ply,
        timeSpentMs: rm.timeSpentMs,
        children: [],
      };
      curr.children.push(child);
      curr = child;
    }
    return root;
  }, [review]);

  const [rootNode, setRootNode] = useState<UnifiedNode>(initialTree);
  const [preferredChildren, setPreferredChildren] = useState<Record<string, string>>({});
  const [activePath, setActivePath] = useState<string[]>(() => {
    const p: string[] = [];
    let curr = initialTree;
    for (let i = 0; i < Math.max(0, reviewIndex); i++) {
      if (curr.children.length === 0) break;
      p.push(curr.children[0].uci);
      curr = curr.children[0];
    }
    return p;
  });

  const seekToPosition = useCallback(
    (idx: number) => {
      setActivePath(review.moves.slice(0, idx).map((m) => m.from + m.to + (m.promotion ?? "")));
    },
    [review.moves]
  );

  const getActiveNode = useCallback(() => {
    let curr = rootNode;
    for (const uci of activePath) {
      const next = curr.children.find((c) => c.uci === uci);
      if (!next) break;
      curr = next;
    }
    return curr;
  }, [rootNode, activePath]);

  const activeNode = getActiveNode();
  const activeFen = activeNode.fen;

  useEffect(() => {
    setReviewIndex(activePath.length);
  }, [activePath.length, setReviewIndex]);

  const [sidebarTab, setSidebarTab] = useState<"engine" | "report" | "explorer">(
    initialSidebarTab ?? "engine"
  );
  const [reportSession, setReportSession] = useState(() => ({
    gameId: review.game.id,
    requested: initialSidebarTab === "report" || Boolean(review.cachedAnnotations?.length),
  }));
  const reportRequested =
    reportSession.gameId === review.game.id
      ? reportSession.requested
      : initialSidebarTab === "report";
  const liveAnalysisEnabled = sidebarTab === "engine";
  const { lines, depth, isSearching, error } = useLiveAnalysis(activeFen, liveAnalysisEnabled);

  const gameAnalysis = useGameAnalysis(review.positions, review.moves, reportRequested, {
    gameId: review.game.id,
    cachedAnnotations: review.cachedAnnotations,
  });

  const snapshotByFen = useMemo(() => {
    const map = new Map<string, PositionEvaluationSnapshot>();
    for (const snapshot of gameAnalysis.snapshots) {
      map.set(snapshot.fen, snapshot);
    }
    return map;
  }, [gameAnalysis.snapshots]);

  const currentOpening = useMemo((): OpeningInfo | null => {
    let opening: OpeningInfo | null = lookupOpening(review.positions[0]);
    let node = rootNode;
    for (const uci of activePath) {
      const next = node.children.find((child) => child.uci === uci);
      if (!next) break;
      node = next;
      const nextOpening = lookupOpening(node.fen);
      if (nextOpening) opening = nextOpening;
    }
    if (!opening && review.game.openingEco && review.game.openingName) {
      return { eco: review.game.openingEco, name: review.game.openingName };
    }
    return opening;
  }, [activePath, review.game.openingEco, review.game.openingName, review.positions, rootNode]);

  const isMainlinePath = useMemo(
    () =>
      activePath.every((uci, index) => {
        const move = review.moves[index];
        return !!move && uci === `${move.from}${move.to}${move.promotion ?? ""}`;
      }),
    [activePath, review.moves]
  );

  const mainlineClassification = useMemo(() => {
    if (!isMainlinePath || activePath.length === 0) return null;
    const move = review.moves[activePath.length - 1];
    if (!move) return null;
    return (
      gameAnalysis.moves.find((a) => a.ply === move.ply && a.san === move.san)?.classification ??
      null
    );
  }, [activePath.length, gameAnalysis.moves, isMainlinePath, review.moves]);

  const liveCurrentSnapshot = useMemo((): PositionEvaluationSnapshot | null => {
    if (lines.length === 0 || depth < MIN_CLASSIFY_DEPTH) return null;
    return {
      fen: activeFen,
      score: lines[0].score,
      depth,
      topMove: lines[0].move,
      secondScore: lines[1]?.score,
    };
  }, [activeFen, lines, depth]);

  const parentNode = useMemo(() => {
    let p = rootNode;
    for (const uci of activePath.slice(0, -1)) {
      const next = p.children.find((c) => c.uci === uci);
      if (!next) return null;
      p = next;
    }
    return p;
  }, [activePath, rootNode]);

  const liveClassification = useMemo(() => {
    if (mainlineClassification) return mainlineClassification;
    if (activePath.length === 0 || !parentNode) return null;
    const previous = snapshotByFen.get(parentNode.fen);
    const current = snapshotByFen.get(activeFen) ?? liveCurrentSnapshot;
    const playedUci = activePath[activePath.length - 1];
    if (!previous || !current) return null;
    return classifyReviewedMove({
      parentFen: parentNode.fen,
      currentFen: activeFen,
      playedUci,
      previous,
      current,
    });
  }, [activePath, activeFen, liveCurrentSnapshot, mainlineClassification, parentNode, snapshotByFen]);

  const [savedPuzzlePlies, setSavedPuzzlePlies] = useState<Set<number>>(new Set());
  const [savingPuzzle, setSavingPuzzle] = useState(false);
  const [tryFix, setTryFix] = useState<{
    mistakePly: number;
    prePath: string[];
    bestUci: string;
    bestSan: string;
    status: "trying" | "solved" | "wrong";
    triedSan?: string;
  } | null>(null);

  const handleSaveAsPuzzle = useCallback(async () => {
    if (!parentNode || activePath.length === 0) return;
    const prevSnap = snapshotByFen.get(parentNode.fen);
    const currSnap = snapshotByFen.get(activeFen) ?? liveCurrentSnapshot;
    const bestMove = prevSnap?.topMove ?? lines[0]?.move;
    if (!bestMove) return;

    setSavingPuzzle(true);
    try {
      const res = await fetch("/api/puzzles", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await getClientAuthHeaders()) },
        body: JSON.stringify({
          gameId: review.game.id,
          fen: parentNode.fen,
          blunderMove: activePath[activePath.length - 1],
          solutionMove: bestMove,
          evalBefore: prevSnap?.score ?? 0,
          evalAfter: currSnap?.score ?? 0,
          moveNumber: Math.ceil(activePath.length / 2),
          expectedColor: effectiveViewerColor ?? undefined,
        }),
      });
      if (res.ok) {
        setSavedPuzzlePlies((prev) => new Set(prev).add(activePath.length));
      }
    } finally {
      setSavingPuzzle(false);
    }
  }, [activeFen, activePath, effectiveViewerColor, lines, liveCurrentSnapshot, parentNode, review.game.id, snapshotByFen]);

  const boardBoxRef = useRef<HTMLDivElement | null>(null);
  const boardSlotRef = useRef<HTMLDivElement | null>(null);
  const [boardHeight, setBoardHeight] = useState<number | null>(null);
  const [boardSlotSize, setBoardSlotSize] = useState<{ width: number; height: number } | null>(null);
  const [promotionPending, setPromotionPending] = useState<{
    orig: Key;
    dest: Key;
    color: "w" | "b";
  } | null>(null);

  const engineShapes = useMemo((): DrawShape[] => {
    if (tryFix && tryFix.status === "trying") return [];
    if (sidebarTab === "engine" && lines.length > 0 && depth >= 4) {
      return lines.slice(0, 2).map((line, i) => ({
        orig: line.move.slice(0, 2) as Key,
        dest: line.move.slice(2, 4) as Key,
        brush: i === 0 ? "paleBlue" : "paleGrey",
      }));
    }
    const cachedTop = parentNode ? snapshotByFen.get(activeFen)?.topMove : undefined;
    if (cachedTop && cachedTop.length >= 4) {
      return [
        {
          orig: cachedTop.slice(0, 2) as Key,
          dest: cachedTop.slice(2, 4) as Key,
          brush: "paleBlue",
        },
      ];
    }
    return [];
  }, [activeFen, depth, lines, parentNode, sidebarTab, snapshotByFen, tryFix]);

  const isCompact = windowWidth < 1100;
  const boardSize = useMemo(() => {
    if (!boardSlotSize) return null;
    if (isCompact) {
      const size = Math.floor(Math.min(boardSlotSize.width, 560) - 2);
      return size > 0 ? size : null;
    }
    const chromeWidth = 66;
    const max = 900;
    const reservedVertical = 86;
    const usableHeight = Math.max(0, boardSlotSize.height - reservedVertical);
    const size = Math.floor(
      Math.max(0, Math.min(usableHeight, boardSlotSize.width - chromeWidth, max) - 2)
    );
    return size > 0 ? size : null;
  }, [boardSlotSize, isCompact]);

  useEffect(() => {
    const syncWindowWidth = () => setWindowWidth(window.innerWidth);
    syncWindowWidth();
    window.addEventListener("resize", syncWindowWidth);
    return () => window.removeEventListener("resize", syncWindowWidth);
  }, []);

  useEffect(() => {
    const el = boardBoxRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) setBoardHeight(Math.max(0, Math.round(rect.height)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = boardSlotRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) setBoardSlotSize({ width: rect.width, height: rect.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const viewerTurn = viewerTurnForColor(effectiveViewerColor);

  const prevUserError = useMemo(
    () => findAdjacentReviewError(gameAnalysis.moves, reviewIndex, -1, effectiveViewerColor),
    [effectiveViewerColor, gameAnalysis.moves, reviewIndex]
  );

  const nextUserError = useMemo(
    () => findAdjacentReviewError(gameAnalysis.moves, reviewIndex, 1, effectiveViewerColor),
    [effectiveViewerColor, gameAnalysis.moves, reviewIndex]
  );

  const jumpToError = useCallback(
    (dir: -1 | 1) => {
      const target = dir === -1 ? prevUserError : nextUserError;
      if (target) {
        setTryFix(null);
        seekToPosition(target.ply);
      }
    },
    [nextUserError, prevUserError, seekToPosition]
  );

  const goLeft = useCallback(() => {
    setTryFix(null);
    setActivePath((prev) => prev.slice(0, Math.max(0, prev.length - 1)));
  }, []);

  const goRight = useCallback(() => {
    setActivePath((prev) => {
      let curr = rootNode;
      for (const uci of prev) {
        const next = curr.children.find((c) => c.uci === uci);
        if (!next) return prev;
        curr = next;
      }
      if (curr.children.length === 0) return prev;
      let nextUci = curr.children[0].uci;
      const pref = preferredChildren[prev.join(",")];
      if (pref && curr.children.some((c) => c.uci === pref)) nextUci = pref;
      const nextNode = curr.children.find((c) => c.uci === nextUci) ?? curr.children[0];
      const san = nextNode?.san ?? "";
      const sType = san.includes("+") || san.includes("#")
        ? "check"
        : san === "O-O" || san === "O-O-O"
          ? "castle"
          : san.includes("x")
            ? "capture"
            : "move";
      playChessSound(sType, prefs.soundEnabled);
      return [...prev, nextUci];
    });
  }, [rootNode, preferredChildren, prefs.soundEnabled]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey
      ) {
        return;
      }
      if (e.key === "ArrowLeft") goLeft();
      if (e.key === "ArrowRight") goRight();
      if (e.key === "f" || e.key === "F") {
        setOrientation((o) => (o === "white" ? "black" : "white"));
      }
      if (e.key === "[" || e.key === "p" || e.key === "P") jumpToError(-1);
      if (e.key === "]" || e.key === "n" || e.key === "N") jumpToError(1);
      if (e.key === "Home") {
        setTryFix(null);
        setActivePath([]);
      }
      if (e.key === "End") {
        setActivePath((prev) => {
          const np = [...prev];
          let curr = rootNode;
          for (const uci of np) {
            const next = curr.children.find((c) => c.uci === uci);
            if (!next) return prev;
            curr = next;
          }
          while (curr.children.length > 0) {
            const pref = preferredChildren[np.join(",")];
            let nextUci = curr.children[0].uci;
            if (pref && curr.children.some((c) => c.uci === pref)) nextUci = pref;
            np.push(nextUci);
            const next = curr.children.find((c) => c.uci === nextUci);
            if (!next) break;
            curr = next;
          }
          return np;
        });
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [goLeft, goRight, jumpToError, rootNode, preferredChildren]);

  const activePathRef = useRef(activePath);
  useEffect(() => {
    activePathRef.current = activePath;
  }, [activePath]);
  const rootNodeRef = useRef(rootNode);
  useEffect(() => {
    rootNodeRef.current = rootNode;
  }, [rootNode]);

  const applyBranchSequence = useCallback(
    (uciMoves: string[]) => {
      if (uciMoves.length === 0) return;
      const currentPath = activePathRef.current;
      const currentRoot: UnifiedNode = JSON.parse(JSON.stringify(rootNodeRef.current));

      let currNode = currentRoot;
      for (const uci of currentPath) {
        const next = currNode.children.find((c: UnifiedNode) => c.uci === uci);
        if (!next) break;
        currNode = next;
      }

      let currState = [...currentPath];
      const pathsToPref: { pathStr: string; uci: string }[] = [];

      for (const uciMove of uciMoves) {
        let existingChild = currNode.children.find((c: UnifiedNode) => c.uci === uciMove);
        if (!existingChild) {
          const chess = new Chess(currNode.fen);
          try {
            const move =
              uciMove.length > 4
                ? chess.move({
                    from: uciMove.slice(0, 2),
                    to: uciMove.slice(2, 4),
                    promotion: uciMove.slice(4, 5),
                  })
                : chess.move({ from: uciMove.slice(0, 2), to: uciMove.slice(2, 4) });
            if (!move) break;
            playChessSound(soundForMove(move, chess.inCheck()), prefs.soundEnabled);
            existingChild = {
              uci: uciMove,
              san: move.san,
              fen: chess.fen(),
              ply: currNode.ply + 1,
              timeSpentMs: null,
              children: [],
            };
            currNode.children.push(existingChild);
          } catch {
            break;
          }
        }
        pathsToPref.push({ pathStr: currState.join(","), uci: uciMove });
        currState = [...currState, uciMove];
        currNode = existingChild;
      }

      setRootNode(currentRoot);
      setActivePath(currState);
      if (pathsToPref.length > 0) {
        setPreferredChildren((prev) => {
          const next = { ...prev };
          for (const pt of pathsToPref) next[pt.pathStr] = pt.uci;
          return next;
        });
      }
    },
    [prefs.soundEnabled]
  );

  const attemptTryFixMove = useCallback(
    (uci: string) => {
      if (!tryFix || tryFix.status === "solved") return false;
      const prePathKey = tryFix.prePath.join(",");
      const currentPathKey = activePathRef.current.join(",");
      if (currentPathKey !== prePathKey) return false;

      let currNode = rootNodeRef.current;
      for (const step of activePathRef.current) {
        const next = currNode.children.find((c) => c.uci === step);
        if (!next) break;
        currNode = next;
      }
      const chess = new Chess(currNode.fen);
      let mv = null;
      try {
        mv =
          uci.length > 4
            ? chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4, 5) })
            : chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4) });
      } catch {
        mv = null;
      }
      if (!mv) return true;

      const playedUci = `${mv.from}${mv.to}${mv.promotion ?? ""}`;
      if (playedUci === tryFix.bestUci) {
        setTryFix({ ...tryFix, status: "solved", triedSan: mv.san });
        applyBranchSequence([playedUci]);
        window.setTimeout(() => playChessSound("correct", prefs.soundEnabled), 70);
      } else {
        setTryFix({ ...tryFix, status: "wrong", triedSan: mv.san });
        playChessSound("wrong", prefs.soundEnabled);
      }
      return true;
    },
    [applyBranchSequence, prefs.soundEnabled, tryFix]
  );

  const handleBoardMove = useCallback(
    (orig: Key, dest: Key) => {
      try {
        let currNode = rootNodeRef.current;
        for (const uciStep of activePathRef.current) {
          const next = currNode.children.find((c) => c.uci === uciStep);
          if (!next) break;
          currNode = next;
        }
        const chess = new Chess(currNode.fen);
        const piece = chess.get(orig as Square);
        if (
          piece?.type === "p" &&
          ((piece.color === "w" && dest[1] === "8") || (piece.color === "b" && dest[1] === "1"))
        ) {
          setPromotionPending({ orig, dest, color: piece.color });
          return;
        }
      } catch {}
      const candidateUci = `${orig}${dest}`;
      if (attemptTryFixMove(candidateUci)) return;
      applyBranchSequence([candidateUci]);
    },
    [applyBranchSequence, attemptTryFixMove]
  );

  const isInVariation = useMemo(() => {
    for (let i = 0; i < activePath.length; i++) {
      const m = review.moves[i];
      const mainUci = m ? m.from + m.to + (m.promotion ?? "") : null;
      if (mainUci === null || activePath[i] !== mainUci) return true;
    }
    return false;
  }, [activePath, review.moves]);

  const gameOverResult = useMemo(() => {
    try {
      const chess = new Chess(activeFen);
      if (chess.isCheckmate()) return chess.turn() === "b" ? "1-0" : "0-1";
      if (chess.isStalemate() || chess.isDraw() || chess.isThreefoldRepetition() || chess.isInsufficientMaterial()) {
        return "½-½";
      }
    } catch {}
    return null;
  }, [activeFen]);

  const boardAnnotation = useMemo((): MoveAnnotationOverlay | undefined => {
    if (activePath.length === 0) return undefined;
    const cls = liveClassification ?? "";
    if (!cls || cls === "book" || cls === "excellent" || cls === "good") return undefined;
    const lastUci = activePath[activePath.length - 1];
    const SYMBOLS: Record<string, string> = {
      brilliant: "!!",
      great: "!",
      best: "★",
      inaccuracy: "?!",
      mistake: "?",
      blunder: "??",
      miss: "✗",
    };
    const symbol = SYMBOLS[cls];
    if (!symbol) return undefined;
    return {
      square: lastUci.slice(2, 4) as Key,
      symbol,
      color: CLASSIFICATION_COLOR[cls] ?? "#999",
    };
  }, [activePath, liveClassification]);

  const whiteEval =
    lines[0]?.score ?? snapshotByFen.get(activeFen)?.score ?? 0;

  const initialClockSeconds = useMemo(
    () => parseInitialClockSeconds(review.game.timeControl),
    [review.game.timeControl]
  );
  const clockAtPosition = useMemo(() => {
    if (initialClockSeconds === null) return { whiteClock: null, blackClock: null };
    let whiteMs = 0;
    let blackMs = 0;
    const d = Math.min(activePath.length, review.moves.length);
    for (let i = 0; i < d; i++) {
      const move = review.moves[i];
      if (typeof move?.timeSpentMs !== "number") continue;
      if (move.ply % 2 === 1) whiteMs += move.timeSpentMs;
      else blackMs += move.timeSpentMs;
    }
    return {
      whiteClock: Math.max(0, initialClockSeconds - Math.floor(whiteMs / 1000)),
      blackClock: Math.max(0, initialClockSeconds - Math.floor(blackMs / 1000)),
    };
  }, [initialClockSeconds, activePath.length, review.moves]);

  const topBoardProfile =
    orientation === "white"
      ? {
          color: "black" as const,
          name: review.game.black,
          rating: review.game.blackRating,
          clock: formatClock(clockAtPosition.blackClock),
        }
      : {
          color: "white" as const,
          name: review.game.white,
          rating: review.game.whiteRating,
          clock: formatClock(clockAtPosition.whiteClock),
        };
  const bottomBoardProfile =
    orientation === "white"
      ? {
          color: "white" as const,
          name: review.game.white,
          rating: review.game.whiteRating,
          clock: formatClock(clockAtPosition.whiteClock),
        }
      : {
          color: "black" as const,
          name: review.game.black,
          rating: review.game.blackRating,
          clock: formatClock(clockAtPosition.blackClock),
        };

  const resultLabel =
    review.game.result === "win" ? "1-0" : review.game.result === "loss" ? "0-1" : "½-½";

  const nodeClassifications = useMemo(() => {
    const map: Record<string, import("@/lib/analysis").MoveClassification> = {};
    let path: string[] = [];
    for (let i = 0; i < gameAnalysis.moves.length && i < review.moves.length; i++) {
      const rm = review.moves[i];
      path = [...path, rm.from + rm.to + (rm.promotion ?? "")];
      map[path.join(",")] = gameAnalysis.moves[i].classification;
    }
    return map;
  }, [gameAnalysis.moves, review.moves]);

  const currentErrorBestUci =
    activePath.length > 0
      ? snapshotByFen.get(parentNode?.fen ?? "")?.topMove ?? null
      : null;

  const currentParentTurn: "w" | "b" | null = parentNode
    ? parentNode.fen.split(" ")[1] === "b"
      ? "b"
      : "w"
    : null;

  const matchesViewerTurn = !viewerTurn || currentParentTurn === viewerTurn;

  const isReviewableError =
    isMainlinePath &&
    matchesViewerTurn &&
    Boolean(currentErrorBestUci) &&
    isReviewErrorClassification(liveClassification ?? "");

  const startTryFix = useCallback(() => {
    if (!parentNode || !currentErrorBestUci || activePath.length === 0) return;
    let bestSan = currentErrorBestUci;
    try {
      const c = new Chess(parentNode.fen);
      const mv = c.move({
        from: currentErrorBestUci.slice(0, 2),
        to: currentErrorBestUci.slice(2, 4),
        promotion: currentErrorBestUci.length > 4 ? currentErrorBestUci[4] : undefined,
      });
      if (mv) bestSan = mv.san;
    } catch {}
    const prePath = activePath.slice(0, -1);
    setTryFix({
      mistakePly: activePath.length,
      prePath,
      bestUci: currentErrorBestUci,
      bestSan,
      status: "trying",
    });
    setActivePath(prePath);
  }, [activePath, currentErrorBestUci, parentNode]);

  const canSaveAsPuzzle =
    activePath.length > 0 &&
    matchesViewerTurn &&
    Boolean(snapshotByFen.get(parentNode?.fen ?? "")?.topMove || lines[0]?.move);

  return (
    <div
      className="flex flex-1 flex-col bg-[var(--bg-base)] overflow-hidden"
      style={{ height: isCompact ? "auto" : "calc(100dvh - 56px)" }}
    >
      {/* Sub-header */}
      <div className="flex flex-wrap items-center gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2 shrink-0">
        <button
          type="button"
          onClick={onClose}
          className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1 text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
        >
          <NavPrev /> Back
        </button>

        <div className="flex items-center gap-2 min-w-0 text-xs">
          <PlayerAvatar
            name={review.game.white}
            size={20}
            platform={inferPlatformFromGameId(review.game.lichessGameId ?? review.game.id)}
          />
          <span className="font-bold truncate">{review.game.white}</span>
          <span className="text-[var(--text-muted)]">vs</span>
          <PlayerAvatar
            name={review.game.black}
            size={20}
            platform={inferPlatformFromGameId(review.game.lichessGameId ?? review.game.id)}
          />
          <span className="font-bold truncate">{review.game.black}</span>
          <span className="rounded bg-[var(--bg-elevated)] px-2 py-0.5 font-bold text-[var(--accent)]">
            {resultLabel}
          </span>
          <span className="text-[var(--text-muted)] hidden sm:inline">
            {new Date(review.game.playedAt).toLocaleDateString()}
          </span>
        </div>

        <div className="ml-auto flex items-center gap-2">
          {isCompact && (
            <button
              type="button"
              onClick={() => setOrientation((o) => (o === "white" ? "black" : "white"))}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] px-2 py-1 text-[11px] font-semibold text-[var(--text-primary)]"
              title="Flip board"
            >
              <RotateCw className="h-3.5 w-3.5" /> Flip
            </button>
          )}
          {currentOpening && (
            <span className="hidden md:inline-block max-w-[260px] truncate rounded-full border border-[var(--accent)]/30 bg-[var(--accent-dim)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--accent)]">
              {currentOpening.eco} · {currentOpening.name}
            </span>
          )}
          {isReviewableError && !tryFix && (
            <button
              type="button"
              onClick={startTryFix}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--orange)]/40 bg-[var(--orange-dim)] px-2.5 py-1 text-[11px] font-bold text-[var(--orange)] hover:brightness-110"
              title="Step back and find the better move yourself"
            >
              Try to Fix
            </button>
          )}
          {canSaveAsPuzzle && (
            <button
              type="button"
              disabled={savingPuzzle || savedPuzzlePlies.has(activePath.length)}
              onClick={() => void handleSaveAsPuzzle()}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--green)]/40 bg-[var(--green-dim)] px-2.5 py-1 text-[11px] font-bold text-[var(--green)] disabled:opacity-60"
            >
              {savedPuzzlePlies.has(activePath.length) ? (
                <>
                  <Check className="h-3.5 w-3.5" /> Saved to Puzzles
                </>
              ) : (
                <>
                  <BookmarkPlus className="h-3.5 w-3.5" /> Save as Puzzle
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Main split */}
      <div className="flex flex-1 min-h-0 flex-col lg:flex-row overflow-y-auto lg:overflow-hidden">
        {/* Board column */}
        <div className="flex flex-1 items-center justify-center p-3 lg:p-5 min-w-0 min-h-0">
          <div ref={boardSlotRef} className="flex items-stretch justify-center w-full h-full min-h-0">
            {!isCompact && (
              <EvalBar score={whiteEval} orientation={orientation} gameResult={gameOverResult} />
            )}
            {!isCompact && (
              <div className="w-10 flex items-center justify-center shrink-0">
                <button
                  type="button"
                  onClick={() => setOrientation((o) => (o === "white" ? "black" : "white"))}
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  title="Flip board"
                >
                  <RotateCw className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            <div
              style={{
                width: boardSize ? `${boardSize}px` : isCompact ? "min(100%, 560px)" : "min(860px, 100%)",
              }}
              className="self-center flex flex-col gap-1.5 relative shrink-0"
            >
              <PlayerChip player={topBoardProfile} viewerColor={effectiveViewerColor} />
              <div ref={boardBoxRef} className="relative w-full shadow-[var(--shadow-board)] rounded-lg">
                {isInVariation && (
                  <div className="pointer-events-none absolute inset-0 z-10 rounded-lg ring-2 ring-[var(--accent)]/60" />
                )}
                {promotionPending && (
                  <div className="absolute inset-0 z-20 flex items-center justify-center rounded-lg bg-black/60">
                    <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] p-3 flex gap-2">
                      {(["q", "r", "b", "n"] as const).map((p) => (
                        <button
                          key={p}
                          type="button"
                          onClick={() => {
                            const uci = `${promotionPending.orig}${promotionPending.dest}${p}`;
                            setPromotionPending(null);
                            if (!attemptTryFixMove(uci)) applyBranchSequence([uci]);
                          }}
                          className="h-12 w-12 rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] text-2xl font-bold uppercase"
                        >
                          {p}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <ChessBoard
                  fen={activeFen}
                  orientation={orientation}
                  interactive
                  onMove={handleBoardMove}
                  showCoordinates={prefs.showCoordinates}
                  theme={prefs.boardTheme}
                  annotation={boardAnnotation}
                  shapes={engineShapes}
                />
              </div>
              <PlayerChip player={bottomBoardProfile} viewerColor={effectiveViewerColor} />
            </div>
          </div>
        </div>

        {/* Right sidebar */}
        <aside
          style={{ height: isCompact ? "auto" : boardHeight ? `${boardHeight}px` : "100%" }}
          className="w-full lg:w-[390px] shrink-0 self-center flex flex-col border-t lg:border-t-0 lg:border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden"
        >
          {tryFix && (
            <div
              className={`border-b px-3 py-2 text-xs flex items-center justify-between gap-2 shrink-0 ${
                tryFix.status === "solved"
                  ? "border-[var(--green)]/40 bg-[var(--green-dim)] text-[var(--green)]"
                  : tryFix.status === "wrong"
                    ? "border-[var(--red)]/40 bg-[var(--red-dim)] text-[var(--red)]"
                    : "border-[var(--orange)]/40 bg-[var(--orange-dim)] text-[var(--orange)]"
              }`}
            >
              <span className="font-semibold">
                {tryFix.status === "trying" && `Find the best move instead of move ${Math.ceil(tryFix.mistakePly / 2)}`}
                {tryFix.status === "wrong" && `${tryFix.triedSan ?? "That move"} isn't best — try again`}
                {tryFix.status === "solved" && `Solved! ${tryFix.bestSan} was the best fix.`}
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                {tryFix.status !== "solved" && (
                  <button
                    type="button"
                    onClick={() => {
                      setTryFix({ ...tryFix, status: "solved" });
                      applyBranchSequence([tryFix.bestUci]);
                    }}
                    className="rounded border border-current/35 px-2 py-0.5 text-[10px] font-bold"
                  >
                    Reveal
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setTryFix(null)}
                  className="rounded border border-current/35 px-2 py-0.5 text-[10px] font-bold"
                >
                  Close
                </button>
              </div>
            </div>
          )}

          {/* 3 Sidebar Tabs */}
          <div className="grid grid-cols-3 border-b border-[var(--border-subtle)] bg-[#151411] shrink-0">
            {(["engine", "report", "explorer"] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => {
                  if (tab === "report") {
                    setReportSession({ gameId: review.game.id, requested: true });
                  }
                  setSidebarTab(tab);
                }}
                className={`py-2.5 text-[11px] font-bold uppercase tracking-wider border-b-2 transition ${
                  sidebarTab === tab
                    ? "border-[var(--green)] text-[var(--text-primary)] bg-[var(--bg-surface)]"
                    : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                }`}
              >
                {tab}
              </button>
            ))}
          </div>

          {sidebarTab === "engine" && (
            <>
              <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-1.5 text-[11px] shrink-0">
                <div className="flex items-center gap-2">
                  <span
                    className={`h-2 w-2 rounded-full ${isSearching ? "bg-[var(--green)]" : "bg-[#444]"}`}
                  />
                  <span className="font-bold text-[var(--text-secondary)]">SF18</span>
                  {liveClassification && (
                    <span
                      style={{ color: CLASSIFICATION_COLOR[liveClassification] }}
                      className="font-bold"
                    >
                      · {activeNode.san} is {CLASSIFICATION_LABEL[liveClassification] ?? liveClassification}
                    </span>
                  )}
                </div>
                <span className="font-mono text-[var(--green)]">
                  {depth > 0 ? `d${depth}` : isSearching ? "…" : "—"}
                </span>
              </div>

              <div className="border-b border-[var(--border-subtle)] shrink-0">
                {error ? (
                  <div className="p-2.5 text-xs text-[var(--red)]">{error}</div>
                ) : (
                  lines.slice(0, 3).map((line, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() =>
                        applyBranchSequence(line.pvUci.length > 0 ? line.pvUci : [line.move])
                      }
                      className="flex w-full items-center gap-2 px-3 py-2 text-left border-b border-white/[0.04] last:border-b-0 hover:bg-[var(--bg-hover)]"
                    >
                      <span
                        className={`w-12 rounded px-1.5 py-0.5 text-center font-mono text-[11px] font-bold ${
                          line.score >= 0
                            ? "bg-[#eae6df] text-[#141310]"
                            : "bg-[#141310] text-[#eae6df]"
                        }`}
                      >
                        {formatEval(line.score)}
                      </span>
                      <span className="font-bold text-xs text-[var(--text-primary)]">{line.san}</span>
                      <span className="truncate text-[11px] text-[var(--text-muted)]">
                        {line.pv.split(" ").slice(1).join(" ")}
                      </span>
                    </button>
                  ))
                )}
              </div>
            </>
          )}

          {sidebarTab === "report" && (
            <div className="border-b border-[var(--border-subtle)] max-h-[320px] overflow-y-auto shrink-0 p-3">
              {gameAnalysis.isAnalyzing ? (
                <div className="flex flex-col gap-2">
                  {gameAnalysis.positionEvals.length > 1 && (
                    <EvalGraph
                      positionEvals={gameAnalysis.positionEvals}
                      moves={gameAnalysis.moves}
                      currentIndex={reviewIndex}
                      onSeek={seekToPosition}
                      viewerTurn={viewerTurn}
                    />
                  )}
                  <div className="flex justify-between text-xs text-[var(--text-secondary)]">
                    <span>Analysing game…</span>
                    <span className="font-mono text-[var(--blue)]">{gameAnalysis.progress}%</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-[#2a2723] overflow-hidden">
                    <div
                      style={{ width: `${gameAnalysis.progress}%` }}
                      className="h-full bg-gradient-to-r from-[var(--blue)] to-[var(--green)]"
                    />
                  </div>
                </div>
              ) : gameAnalysis.stats ? (
                <div className="flex flex-col gap-3">
                  <div className="rounded-md overflow-hidden border border-[var(--border-subtle)]">
                    <EvalGraph
                      positionEvals={gameAnalysis.positionEvals}
                      moves={gameAnalysis.moves}
                      currentIndex={reviewIndex}
                      onSeek={seekToPosition}
                      viewerTurn={viewerTurn}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {[
                      { name: review.game.white, acc: gameAnalysis.stats.whiteAccuracy },
                      { name: review.game.black, acc: gameAnalysis.stats.blackAccuracy },
                    ].map((p, idx) => (
                      <div
                        key={idx}
                        className="rounded-lg border border-[var(--border-subtle)] bg-[#151411] p-2.5 text-center"
                      >
                        <div className="truncate text-[11px] text-[var(--text-muted)]">{p.name}</div>
                        <div className="mt-0.5 text-lg font-extrabold tabular-nums">
                          {p.acc.toFixed(1)}%
                        </div>
                      </div>
                    ))}
                  </div>
                  {gameAnalysis.stats.phaseAccuracy && (
                    <div className="grid grid-cols-3 gap-1.5 text-center">
                      {(["opening", "middlegame", "endgame"] as const).map((ph) => {
                        const pa = gameAnalysis.stats!.phaseAccuracy![ph];
                        return (
                          <div
                            key={ph}
                            className="rounded-md border border-[var(--border-subtle)] bg-[#141310] px-2 py-1.5"
                          >
                            <div className="text-[9px] font-bold uppercase text-[var(--text-muted)]">
                              {ph}
                            </div>
                            <div className="mt-0.5 text-[11px] font-bold tabular-nums text-[var(--text-secondary)]">
                              {pa.white !== null ? `${pa.white.toFixed(0)}%` : "—"} /{" "}
                              {pa.black !== null ? `${pa.black.toFixed(0)}%` : "—"}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  <div className="grid grid-cols-[1fr_auto_auto] gap-x-3 gap-y-1 text-xs items-center">
                    {gameAnalysis.stats.breakdown.map(({ classification, white, black }) => (
                      <Fragment key={classification}>
                        <div className="flex items-center gap-1.5">
                          <ClassificationIcon cls={classification} size={15} />
                          <span className="text-[11px] text-[var(--text-secondary)]">
                            {CLASSIFICATION_LABEL[classification] ?? classification}
                          </span>
                        </div>
                        <span className="font-bold text-center tabular-nums">{white}</span>
                        <span className="font-bold text-center tabular-nums">{black}</span>
                      </Fragment>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="text-xs text-[var(--text-muted)] text-center py-4">
                  Click Report to analyze this game.
                </div>
              )}
            </div>
          )}

          {sidebarTab === "explorer" && (
            <div className="border-b border-[var(--border-subtle)] max-h-[300px] overflow-y-auto shrink-0">
              <OpeningExplorer fen={activeFen} onPlayMove={(uci) => applyBranchSequence([uci])} />
            </div>
          )}

          {/* Move tree */}
          <div className="flex-1 min-h-0 overflow-y-auto">
            <MoveTree
              rootNode={rootNode}
              activePath={activePath}
              onSelectPath={(path) => setActivePath(path)}
              nodeClassifications={nodeClassifications}
            />
          </div>

          {/* Nav buttons */}
          <div className="flex flex-wrap items-center justify-center gap-1.5 border-t border-[var(--border-subtle)] bg-[#151411] p-2.5 shrink-0">
            {[
              { icon: <NavFirst />, action: () => setActivePath([]), disabled: reviewIndex === 0 },
              { icon: <NavPrev />, action: goLeft, disabled: reviewIndex === 0 },
              { icon: <NavNext />, action: goRight, disabled: activeNode.children.length === 0 },
              {
                icon: <NavLast />,
                action: () => seekToPosition(review.moves.length),
                disabled: activeNode.children.length === 0,
              },
            ].map((btn, i) => (
              <button
                key={i}
                type="button"
                onClick={btn.action}
                disabled={btn.disabled}
                className="flex items-center justify-center rounded-md bg-[var(--bg-elevated)] px-3.5 py-2 text-white disabled:opacity-35 hover:bg-[var(--bg-hover)]"
              >
                {btn.icon}
              </button>
            ))}
            {gameAnalysis.moves.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => jumpToError(-1)}
                  disabled={!prevUserError}
                  className="rounded-md border border-[var(--border)] bg-[#191815] px-2.5 py-2 text-[11px] font-semibold text-[var(--orange)] disabled:opacity-35 hover:bg-[var(--bg-hover)]"
                  title={prevUserError ? "Previous mistake ([ or P)" : "No earlier mistake for your side"}
                >
                  ← Err
                </button>
                <button
                  type="button"
                  onClick={() => jumpToError(1)}
                  disabled={!nextUserError}
                  className="rounded-md border border-[var(--border)] bg-[#191815] px-2.5 py-2 text-[11px] font-semibold text-[var(--orange)] disabled:opacity-35 hover:bg-[var(--bg-hover)]"
                  title={nextUserError ? "Next mistake (] or N)" : "No later mistake for your side"}
                >
                  Err →
                </button>
              </>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
