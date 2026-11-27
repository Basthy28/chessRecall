"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Chess } from "chess.js";
import type { Key } from "chessground/types";
import type { DrawShape } from "chessground/draw";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Download,
  Flame,
  Lightbulb,
  Plus,
  RotateCw,
  Trash2,
  Upload,
} from "lucide-react";
import ChessBoard from "@/components/board/ChessBoard";
import MoveTree, { type UnifiedNode } from "@/components/training/MoveTree";
import OpeningExplorer from "@/components/chess/OpeningExplorer";
import { useLiveAnalysis } from "@/hooks/useLiveAnalysis";
import { getClientAuthHeaders } from "@/lib/supabase";
import { getAllViewerUsernames, readLinkedAccounts } from "@/lib/linkedAccounts";
import { playChessSound, usePreferences } from "@/lib/preferences";
import type {
  FsrsRatingChoice,
  OpeningLeak,
  OpeningMistakeItem,
  PuzzlePhase,
  PuzzleTrainingMode,
  Repertoire,
  RepertoireNode,
  RepertoireTrainCard,
} from "@/types";

interface CuratedMeta {
  slug: string;
  name: string;
  eco: string;
  color: "white" | "black";
  level: "Beginner" | "Intermediate" | "Advanced";
  description: string;
}

interface RepertoireStudioProps {
  onOpenGameReview?: (target: {
    gameId: string;
    reviewIndex?: number;
    sidebarTab?: "engine" | "report";
    viewerColor?: "white" | "black";
  }) => void;
  onDrillPuzzles?: (filter: {
    mode?: PuzzleTrainingMode;
    phase?: PuzzlePhase | "all";
    motif?: string;
    opening?: string;
    color?: "white" | "black" | "all";
  }) => void;
  requestedTarget?: {
    subView?: "library" | "mistakes" | "leaks";
    opening?: string;
    color?: "white" | "black" | "all";
    key: number;
  } | null;
  onRequestedTargetHandled?: () => void;
}

type StudioSubView = "library" | "mistakes" | "builder" | "trainer" | "leaks";

function serializeTreeMoves(node: UnifiedNode, forceMoveNum = false): string {
  if (node.children.length === 0) return "";
  const parts: string[] = [];
  const main = node.children[0];
  if (main.ply % 2 === 1) {
    parts.push(`${Math.ceil(main.ply / 2)}. ${main.san}`);
  } else if (forceMoveNum || node.ply === 0 || node.children.length > 1) {
    parts.push(`${Math.ceil(main.ply / 2)}... ${main.san}`);
  } else {
    parts.push(main.san);
  }

  for (let i = 1; i < node.children.length; i++) {
    const alt = node.children[i];
    const prefix =
      alt.ply % 2 === 1
        ? `${Math.ceil(alt.ply / 2)}. ${alt.san}`
        : `${Math.ceil(alt.ply / 2)}... ${alt.san}`;
    const sub = serializeTreeMoves(alt, false);
    parts.push(`(${sub ? `${prefix} ${sub}` : prefix})`);
  }

  const tail = serializeTreeMoves(main, node.children.length > 1);
  if (tail) parts.push(tail);
  return parts.join(" ");
}

function buildRepertoirePgn(root: UnifiedNode, rep: Repertoire): string {
  const movesStr = serializeTreeMoves(root, false);
  const headers = [
    `[Event "${rep.name.replace(/"/g, "'")}"]`,
    `[Site "ChessRecall"]`,
    `[White "${rep.color === "white" ? "Repertoire" : "?"}"]`,
    `[Black "${rep.color === "black" ? "Repertoire" : "?"}"]`,
    `[Result "*"]`,
  ];
  return `${headers.join("\n")}\n\n${movesStr ? `${movesStr} ` : ""}*\n`;
}

const FSRS_BUTTONS: Array<{
  key: FsrsRatingChoice;
  label: string;
  shortcut: string;
  classes: string;
}> = [
  {
    key: "again",
    label: "Again",
    shortcut: "1",
    classes: "border-[var(--red)]/40 bg-[var(--red-dim)] text-[var(--red)] hover:bg-[var(--red)]/25",
  },
  {
    key: "hard",
    label: "Hard",
    shortcut: "2",
    classes: "border-[var(--orange)]/40 bg-[var(--orange-dim)] text-[var(--orange)] hover:bg-[var(--orange)]/25",
  },
  {
    key: "good",
    label: "Good",
    shortcut: "3",
    classes: "border-[var(--green)]/40 bg-[var(--green-dim)] text-[var(--green)] hover:bg-[var(--green)]/25",
  },
  {
    key: "easy",
    label: "Easy",
    shortcut: "4",
    classes: "border-[var(--teal)]/40 bg-[var(--teal-dim)] text-[var(--teal)] hover:bg-[var(--teal)]/25",
  },
];

function buildTreeFromNodes(nodes: RepertoireNode[]): {
  root: UnifiedNode;
  nodeByPath: Map<string, RepertoireNode>;
} {
  const startFen = new Chess().fen();
  const root: UnifiedNode = {
    uci: "",
    san: "",
    fen: startFen,
    ply: 0,
    timeSpentMs: null,
    children: [],
  };

  const nodeById = new Map<string, RepertoireNode>();
  const unifiedById = new Map<string, UnifiedNode>();
  const childrenByParentFen = new Map<string, RepertoireNode[]>();

  for (const n of nodes) {
    nodeById.set(n.id, n);
    unifiedById.set(n.id, {
      uci: n.move_uci,
      san: n.move_san,
      fen: n.fen,
      ply: n.ply,
      timeSpentMs: null,
      children: [],
    });
    const list = childrenByParentFen.get(n.parent_fen) ?? [];
    list.push(n);
    childrenByParentFen.set(n.parent_fen, list);
  }

  for (const n of nodes) {
    const childUnified = unifiedById.get(n.id)!;
    if (n.parent_id && unifiedById.has(n.parent_id)) {
      unifiedById.get(n.parent_id)!.children.push(childUnified);
    } else if (n.ply === 1) {
      root.children.push(childUnified);
    } else {
      const parentMatch = nodes.find((cand) => cand.fen === n.parent_fen);
      if (parentMatch && unifiedById.has(parentMatch.id)) {
        unifiedById.get(parentMatch.id)!.children.push(childUnified);
      } else {
        root.children.push(childUnified);
      }
    }
  }

  const nodeByPath = new Map<string, RepertoireNode>();
  function indexPaths(uNode: UnifiedNode, path: string[]) {
    for (const child of uNode.children) {
      const nextPath = [...path, child.uci];
      const match = nodes.find((n) => n.fen === child.fen && n.move_uci === child.uci);
      if (match) nodeByPath.set(nextPath.join(","), match);
      indexPaths(child, nextPath);
    }
  }
  indexPaths(root, []);

  return { root, nodeByPath };
}

export default function RepertoireStudio({
  onOpenGameReview,
  onDrillPuzzles,
  requestedTarget = null,
  onRequestedTargetHandled,
}: RepertoireStudioProps) {
  const [prefs] = usePreferences();
  const [subView, setSubView] = useState<StudioSubView>("library");
  const [repertoires, setRepertoires] = useState<Repertoire[]>([]);
  const [curated, setCurated] = useState<CuratedMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusMsg, setStatusMsg] = useState("");

  // Create / Import modal state
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [createTab, setCreateTab] = useState<"custom" | "from-games" | "pgn" | "lichess">("custom");
  const [newName, setNewName] = useState("");
  const [newColor, setNewColor] = useState<"white" | "black">("white");
  const [newDesc, setNewDesc] = useState("");
  const [newPgn, setNewPgn] = useState("");
  const [newStudyUrl, setNewStudyUrl] = useState("");
  const [creating, setCreating] = useState(false);

  // Builder state
  const [activeRep, setActiveRep] = useState<Repertoire | null>(null);
  const [repNodes, setRepNodes] = useState<RepertoireNode[]>([]);
  const [activePath, setActivePath] = useState<string[]>([]);
  const [builderOrientation, setBuilderOrientation] = useState<"white" | "black">("white");
  const [builderSideTab, setBuilderSideTab] = useState<"explorer" | "engine" | "notes">("explorer");
  const [commentDraft, setCommentDraft] = useState("");
  const [showAddPgnBox, setShowAddPgnBox] = useState(false);
  const [appendPgnText, setAppendPgnText] = useState("");

  // Trainer state
  const [trainCards, setTrainCards] = useState<RepertoireTrainCard[]>([]);
  const [trainIdx, setTrainIdx] = useState(0);
  const [trainMode, setTrainMode] = useState<"due" | "new" | "weak" | "all">("due");
  const [trainRepId, setTrainRepId] = useState<string>("");
  const [trainState, setTrainState] = useState<"playing" | "wrong" | "rating">("playing");
  const [trainFen, setTrainFen] = useState<string>(new Chess().fen());
  const [trainLastMove, setTrainLastMove] = useState<[Key, Key] | undefined>();
  const [trainMistakes, setTrainMistakes] = useState(0);
  const [trainRevealed, setTrainRevealed] = useState(false);
  const [trainHintLevel, setTrainHintLevel] = useState<0 | 1 | 2>(0);
  const [trainLoading, setTrainLoading] = useState(false);

  // Opening Leaks state
  const [leaks, setLeaks] = useState<OpeningLeak[]>([]);
  const [leaksLoading, setLeaksLoading] = useState(false);

  // Opening Mistakes state
  const [mistakes, setMistakes] = useState<OpeningMistakeItem[]>([]);
  const [mistakesSummary, setMistakesSummary] = useState<{
    total: number;
    whiteCount: number;
    blackCount: number;
    colorCounts?: { all: number; white: number; black: number };
    topOpenings: Array<{ name: string; eco: string; count: number; avgDrop: number }>;
  } | null>(null);
  const [mistakesLoading, setMistakesLoading] = useState(false);
  const [mistakeColor, setMistakeColor] = useState<"white" | "black" | "all">("all");
  const [mistakeOpening, setMistakeOpening] = useState<string>("all");
  const [mistakeSort, setMistakeSort] = useState<"severity" | "recent">("severity");
  const [addedMistakeIds, setAddedMistakeIds] = useState<Set<string>>(new Set());

  const lastTargetKeyRef = useRef<number | null>(null);

  const loadRepertoires = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/repertoires", { headers: await getClientAuthHeaders() });
      if (!res.ok) return;
      const json = (await res.json()) as { repertoires?: Repertoire[]; curated?: CuratedMeta[] };
      setRepertoires(json.repertoires ?? []);
      setCurated(json.curated ?? []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadRepertoires();
  }, [loadRepertoires]);

  const openBuilder = useCallback(async (rep: Repertoire) => {
    setActiveRep(rep);
    setBuilderOrientation(rep.color);
    setActivePath([]);
    setSubView("builder");
    const res = await fetch(`/api/repertoires/${rep.id}`, { headers: await getClientAuthHeaders() });
    if (res.ok) {
      const json = (await res.json()) as { nodes?: RepertoireNode[] };
      setRepNodes(json.nodes ?? []);
    }
  }, []);

  const startTraining = useCallback(
    async (repId = "", mode: "due" | "new" | "weak" | "all" = trainMode) => {
      setTrainLoading(true);
      setTrainRepId(repId);
      setTrainMode(mode);
      setSubView("trainer");
      try {
        const params = new URLSearchParams({ mode, limit: "25" });
        if (repId) params.set("repertoireId", repId);
        const res = await fetch(`/api/repertoires/train?${params.toString()}`, {
          headers: await getClientAuthHeaders(),
        });
        if (!res.ok) return;
        const json = (await res.json()) as { cards?: RepertoireTrainCard[] };
        setTrainCards(json.cards ?? []);
        setTrainIdx(0);
      } finally {
        setTrainLoading(false);
      }
    },
    [trainMode]
  );

  const loadLeaks = useCallback(async () => {
    setLeaksLoading(true);
    setSubView("leaks");
    try {
      const viewers = getAllViewerUsernames(readLinkedAccounts()).join(",");
      const res = await fetch(`/api/repertoires/leaks?viewers=${encodeURIComponent(viewers)}`, {
        headers: await getClientAuthHeaders(),
      });
      if (res.ok) {
        const json = (await res.json()) as { leaks?: OpeningLeak[] };
        setLeaks(json.leaks ?? []);
      }
    } finally {
      setLeaksLoading(false);
    }
  }, []);

  const loadMistakes = useCallback(
    async (opts?: {
      color?: "white" | "black" | "all";
      opening?: string;
      sort?: "severity" | "recent";
    }) => {
      const nextColor = opts?.color ?? mistakeColor;
      const nextOpening = opts?.opening ?? mistakeOpening;
      const nextSort = opts?.sort ?? mistakeSort;
      setMistakesLoading(true);
      setSubView("mistakes");
      try {
        const viewers = getAllViewerUsernames(readLinkedAccounts()).join(",");
        const params = new URLSearchParams({
          viewers,
          color: nextColor,
          opening: nextOpening,
          sort: nextSort,
        });
        const res = await fetch(`/api/openings/mistakes?${params.toString()}`, {
          headers: await getClientAuthHeaders(),
        });
        if (res.ok) {
            const json = (await res.json()) as {
            mistakes?: OpeningMistakeItem[];
            summary?: {
              total: number;
              whiteCount: number;
              blackCount: number;
              colorCounts?: { all: number; white: number; black: number };
              topOpenings: Array<{ name: string; eco: string; count: number; avgDrop: number }>;
            };
          };
          setMistakes(json.mistakes ?? []);
          if (json.summary) setMistakesSummary(json.summary);
        }
      } finally {
        setMistakesLoading(false);
      }
    },
    [mistakeColor, mistakeOpening, mistakeSort]
  );

  useEffect(() => {
    if (!requestedTarget || lastTargetKeyRef.current === requestedTarget.key) return;
    lastTargetKeyRef.current = requestedTarget.key;
    if (requestedTarget.subView === "mistakes") {
      const nextOpening = requestedTarget.opening ?? "all";
      const nextColor = requestedTarget.color ?? "all";
      setMistakeOpening(nextOpening);
      setMistakeColor(nextColor);
      void loadMistakes({ opening: nextOpening, color: nextColor });
    } else if (requestedTarget.subView === "leaks") {
      void loadLeaks();
    } else {
      setSubView("library");
    }
    onRequestedTargetHandled?.();
  }, [loadLeaks, loadMistakes, onRequestedTargetHandled, requestedTarget]);

  const handleAddMistakeToRepertoire = useCallback(
    async (m: OpeningMistakeItem) => {
      if (!m.fix_pgn) return;
      const target = repertoires.find((r) => r.color === m.player_color);
      if (!target) {
        const createRes = await fetch("/api/repertoires", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(await getClientAuthHeaders()) },
          body: JSON.stringify({
            name: m.player_color === "white" ? "White Corrections" : "Black Corrections",
            color: m.player_color,
            description: "Opening corrections added from real-game mistakes.",
            pgn: m.fix_pgn,
          }),
        });
        if (createRes.ok) {
          setAddedMistakeIds((prev) => new Set(prev).add(m.puzzle_id));
          setStatusMsg(`Created repertoire with fix: ${m.solution_san}.`);
          await loadRepertoires();
        }
        return;
      }

      const res = await fetch(`/api/repertoires/${target.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await getClientAuthHeaders()) },
        body: JSON.stringify({ pgn: m.fix_pgn }),
      });
      if (res.ok) {
        setAddedMistakeIds((prev) => new Set(prev).add(m.puzzle_id));
        setStatusMsg(`Added ${m.solution_san} line to "${target.name}".`);
        await loadRepertoires();
      }
    },
    [loadRepertoires, repertoires]
  );

  const handleCloneCurated = useCallback(
    async (slug: string) => {
      setStatusMsg("Cloning opening into your repertoire…");
      const res = await fetch("/api/repertoires", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await getClientAuthHeaders()) },
        body: JSON.stringify({ curatedSlug: slug }),
      });
      const json = (await res.json()) as { repertoire?: Repertoire; importedMoves?: number; error?: string };
      if (res.ok && json.repertoire) {
        setStatusMsg(`Added "${json.repertoire.name}" (${json.importedMoves ?? 0} moves).`);
        await loadRepertoires();
      } else {
        setStatusMsg(json.error ?? "Failed to clone opening.");
      }
    },
    [loadRepertoires]
  );

  const handleCreateSubmit = useCallback(async () => {
    setCreating(true);
    setStatusMsg("");
    try {
      const payload: Record<string, unknown> = {
        name: newName.trim() || (createTab === "lichess" || createTab === "from-games" ? "" : "My Repertoire"),
        color: newColor,
        description: newDesc.trim(),
      };
      if (createTab === "pgn") payload.pgn = newPgn;
      if (createTab === "lichess") payload.lichessStudy = newStudyUrl;
      if (createTab === "from-games") {
        payload.fromMyGames = true;
        payload.viewers = getAllViewerUsernames(readLinkedAccounts());
      }

      const res = await fetch("/api/repertoires", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await getClientAuthHeaders()) },
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as {
        repertoire?: Repertoire;
        importedMoves?: number;
        gamesScanned?: number;
        error?: string;
      };
      if (!res.ok) {
        setStatusMsg(json.error ?? "Could not create repertoire");
        return;
      }
      setShowCreateModal(false);
      setNewName("");
      setNewDesc("");
      setNewPgn("");
      setNewStudyUrl("");
      if (createTab === "from-games") {
        setStatusMsg(
          `Extracted ${json.importedMoves ?? 0} moves from ${json.gamesScanned ?? 0} recent ${newColor} games.`
        );
      }
      await loadRepertoires();
      if (json.repertoire) {
        await openBuilder(json.repertoire);
      }
    } finally {
      setCreating(false);
    }
  }, [createTab, loadRepertoires, newColor, newDesc, newName, newPgn, newStudyUrl, openBuilder]);

  const handleDeleteRepertoire = useCallback(
    async (rep: Repertoire) => {
      if (!confirm(`Delete repertoire "${rep.name}"?`)) return;
      const res = await fetch(`/api/repertoires/${rep.id}`, {
        method: "DELETE",
        headers: await getClientAuthHeaders(),
      });
      if (res.ok) {
        await loadRepertoires();
      }
    },
    [loadRepertoires]
  );

  // ── Builder tree & derived state ──────────────────────────────────────────
  const { root: treeRoot, nodeByPath } = useMemo(() => buildTreeFromNodes(repNodes), [repNodes]);

  const currentNode = useMemo(() => {
    if (activePath.length === 0) return null;
    return nodeByPath.get(activePath.join(",")) ?? null;
  }, [activePath, nodeByPath]);

  const builderFen = useMemo(() => {
    if (currentNode) return currentNode.fen;
    let curr = treeRoot;
    for (const uci of activePath) {
      const next = curr.children.find((c) => c.uci === uci);
      if (!next) break;
      curr = next;
    }
    return curr.fen;
  }, [activePath, currentNode, treeRoot]);

  const builderLastMove = useMemo((): [Key, Key] | undefined => {
    const lastUci = activePath[activePath.length - 1];
    if (!lastUci || lastUci.length < 4) return undefined;
    return [lastUci.slice(0, 2) as Key, lastUci.slice(2, 4) as Key];
  }, [activePath]);

  useEffect(() => {
    setCommentDraft(currentNode?.comment ?? "");
  }, [currentNode]);

  const { lines: engineLines, depth: engineDepth, isSearching: engineSearching } = useLiveAnalysis(
    builderFen,
    subView === "builder" && builderSideTab === "engine"
  );

  const builderShapes = useMemo((): DrawShape[] => {
    if (subView !== "builder" || builderSideTab !== "engine" || engineLines.length === 0 || engineDepth < 4) {
      return [];
    }
    return engineLines.slice(0, 2).map((l, i) => ({
      orig: l.move.slice(0, 2) as Key,
      dest: l.move.slice(2, 4) as Key,
      brush: i === 0 ? "paleBlue" : "paleGrey",
    }));
  }, [subView, builderSideTab, engineLines, engineDepth]);

  const addMoveInBuilder = useCallback(
    async (uci: string) => {
      if (!activeRep) return;
      const chess = new Chess(builderFen);
      try {
        const mv = chess.move({
          from: uci.slice(0, 2),
          to: uci.slice(2, 4),
          promotion: uci.length > 4 ? uci[4] : "q",
        });
        if (!mv) return;
        playChessSound(mv.captured ? "capture" : chess.inCheck() ? "check" : "move", prefs.soundEnabled);
        const actualUci = `${mv.from}${mv.to}${mv.promotion ?? ""}`;
        const existing = repNodes.find(
          (n) => n.parent_fen === builderFen && n.move_uci === actualUci
        );
        if (existing) {
          setActivePath((prev) => [...prev, actualUci]);
          return;
        }

        const res = await fetch(`/api/repertoires/${activeRep.id}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(await getClientAuthHeaders()) },
          body: JSON.stringify({
            parentId: currentNode?.id ?? null,
            parentFen: builderFen,
            moveUci: actualUci,
            ply: activePath.length + 1,
          }),
        });
        if (res.ok) {
          const json = (await res.json()) as { node?: RepertoireNode };
          if (json.node) {
            setRepNodes((prev) => [...prev, json.node!]);
            setActivePath((prev) => [...prev, actualUci]);
          }
        }
      } catch {
        // illegal
      }
    },
    [activePath.length, activeRep, builderFen, currentNode?.id, prefs.soundEnabled, repNodes]
  );

  const handleSaveComment = useCallback(async () => {
    if (!activeRep || !currentNode) return;
    const res = await fetch(`/api/repertoires/${activeRep.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...(await getClientAuthHeaders()) },
      body: JSON.stringify({ nodeId: currentNode.id, comment: commentDraft }),
    });
    if (res.ok) {
      setRepNodes((prev) =>
        prev.map((n) => (n.id === currentNode.id ? { ...n, comment: commentDraft } : n))
      );
      setStatusMsg("Note saved.");
    }
  }, [activeRep, commentDraft, currentNode]);

  const handleDeleteNode = useCallback(async () => {
    if (!activeRep || !currentNode) return;
    const res = await fetch(`/api/repertoires/${activeRep.id}?nodeId=${currentNode.id}`, {
      method: "DELETE",
      headers: await getClientAuthHeaders(),
    });
    if (res.ok) {
      const refreshed = await fetch(`/api/repertoires/${activeRep.id}`, {
        headers: await getClientAuthHeaders(),
      });
      if (refreshed.ok) {
        const json = (await refreshed.json()) as { nodes?: RepertoireNode[] };
        setRepNodes(json.nodes ?? []);
      }
      setActivePath((prev) => prev.slice(0, -1));
    }
  }, [activeRep, currentNode]);

  const handleAppendPgn = useCallback(async () => {
    if (!activeRep || !appendPgnText.trim()) return;
    const res = await fetch(`/api/repertoires/${activeRep.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(await getClientAuthHeaders()) },
      body: JSON.stringify({ pgn: appendPgnText }),
    });
    if (res.ok) {
      const json = (await res.json()) as { inserted?: number; nodes?: RepertoireNode[] };
      setRepNodes(json.nodes ?? []);
      setAppendPgnText("");
      setShowAddPgnBox(false);
      setStatusMsg(`Imported ${json.inserted ?? 0} new repertoire move(s).`);
    }
  }, [activeRep, appendPgnText]);

  // ── Active Recall Trainer step setup ──────────────────────────────────────
  const currentCard = trainCards[trainIdx] ?? null;

  useEffect(() => {
    if (subView !== "trainer" || !currentCard) return;
    setTrainState("playing");
    setTrainMistakes(0);
    setTrainRevealed(false);
    setTrainHintLevel(0);

    const chess = new Chess();
    const steps = currentCard.line_moves;
    // Play all moves UP TO target node (parent position of target move)
    let lm: [Key, Key] | undefined;
    for (let i = 0; i < steps.length - 1; i++) {
      const uci = steps[i].move_uci;
      chess.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        promotion: uci.length > 4 ? uci[4] : undefined,
      });
      lm = [uci.slice(0, 2) as Key, uci.slice(2, 4) as Key];
    }
    setTrainFen(chess.fen());
    setTrainLastMove(lm);
  }, [currentCard, subView]);

  const handleTrainerMove = useCallback(
    (orig: Key, dest: Key) => {
      if (!currentCard || trainState !== "playing") return;
      const expected = currentCard.node.move_uci;
      const attempted = `${orig}${dest}`;

      if (expected.startsWith(attempted)) {
        const chess = new Chess(trainFen);
        const mv = chess.move({
          from: expected.slice(0, 2),
          to: expected.slice(2, 4),
          promotion: expected.length > 4 ? expected[4] : undefined,
        });
        if (mv) {
          setTrainFen(chess.fen());
          setTrainLastMove([orig, dest]);
        }
        playChessSound("correct", prefs.soundEnabled);
        setTrainState("rating");
      } else {
        playChessSound("wrong", prefs.soundEnabled);
        setTrainMistakes((m) => m + 1);
        setTrainState("wrong");
        window.setTimeout(() => setTrainState("playing"), 700);
      }
    },
    [currentCard, prefs.soundEnabled, trainFen, trainState]
  );

  const handleRevealTrainMove = useCallback(() => {
    if (!currentCard) return;
    const expected = currentCard.node.move_uci;
    const chess = new Chess(trainFen);
    const mv = chess.move({
      from: expected.slice(0, 2),
      to: expected.slice(2, 4),
      promotion: expected.length > 4 ? expected[4] : undefined,
    });
    if (mv) {
      setTrainFen(chess.fen());
      setTrainLastMove([expected.slice(0, 2) as Key, expected.slice(2, 4) as Key]);
    }
    setTrainRevealed(true);
    setTrainState("rating");
  }, [currentCard, trainFen]);

  const handleRateCard = useCallback(
    async (choice: FsrsRatingChoice) => {
      if (!currentCard) return;
      const res = await fetch("/api/repertoires/train", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...(await getClientAuthHeaders()) },
        body: JSON.stringify({
          nodeId: currentCard.node.id,
          choice,
          mistakes: trainMistakes,
          revealed: trainRevealed,
        }),
      });
      if (!res.ok) {
        setStatusMsg("Could not save rating. Please retry.");
        return;
      }
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("chessrecall:progress-updated"));
      }
      if (trainIdx >= trainCards.length - 1) {
        playChessSound("complete", prefs.soundEnabled);
        setTrainIdx(trainCards.length);
        void loadRepertoires();
      } else {
        setTrainIdx((i) => i + 1);
      }
    },
    [currentCard, loadRepertoires, prefs.soundEnabled, trainCards.length, trainIdx, trainMistakes, trainRevealed]
  );

  useEffect(() => {
    if (subView !== "trainer" || trainState !== "rating") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "1") void handleRateCard("again");
      else if (e.key === "2") void handleRateCard("hard");
      else if (e.key === "3") void handleRateCard("good");
      else if (e.key === "4") void handleRateCard("easy");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handleRateCard, subView, trainState]);

  const trainerHintSquare: Key | null =
    trainHintLevel >= 1 && currentCard ? (currentCard.node.move_uci.slice(0, 2) as Key) : null;
  const trainerShapes: DrawShape[] =
    trainHintLevel >= 2 && currentCard
      ? [
          {
            orig: currentCard.node.move_uci.slice(0, 2) as Key,
            dest: currentCard.node.move_uci.slice(2, 4) as Key,
            brush: "green",
          },
        ]
      : [];

  // ── RENDER: BUILDER ───────────────────────────────────────────────────────
  if (subView === "builder" && activeRep) {
    return (
      <div className="flex flex-1 flex-col min-h-0 bg-[var(--bg-base)]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setSubView("library");
                void loadRepertoires();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> Repertoires
            </button>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-bold text-[var(--text-primary)]">{activeRep.name}</span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                    activeRep.color === "white"
                      ? "bg-[#eae6df] text-[#141310]"
                      : "bg-[#2b2926] text-[#eae6df] border border-[var(--border)]"
                  }`}
                >
                  {activeRep.color}
                </span>
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                Play moves on the board or click Explorer moves to build lines · {repNodes.length} nodes
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowAddPgnBox((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <Upload className="h-3.5 w-3.5" /> Import PGN
            </button>
            <button
              type="button"
              onClick={() => {
                const pgnText = buildRepertoirePgn(treeRoot, activeRep);
                if (typeof navigator !== "undefined" && navigator.clipboard) {
                  void navigator.clipboard.writeText(pgnText).catch(() => undefined);
                }
                const blob = new Blob([pgnText], { type: "application/x-chess-pgn" });
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = `${activeRep.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.pgn`;
                a.click();
                URL.revokeObjectURL(url);
                setStatusMsg("PGN copied and downloaded.");
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <Download className="h-3.5 w-3.5" /> Export PGN
            </button>
            <button
              type="button"
              onClick={() => setBuilderOrientation((o) => (o === "white" ? "black" : "white"))}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              title="Flip board"
            >
              <RotateCw className="h-3.5 w-3.5" /> Flip
            </button>
            <button
              type="button"
              onClick={() => void startTraining(activeRep.id, "due")}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--green)]/40 bg-[var(--green-dim)] px-3 py-1.5 text-xs font-bold text-[var(--green)] hover:bg-[var(--green)]/25"
            >
              <Flame className="h-3.5 w-3.5" /> Train This Repertoire
            </button>
          </div>
        </div>

        {showAddPgnBox && (
          <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3 flex flex-col gap-2">
            <textarea
              value={appendPgnText}
              onChange={(e) => setAppendPgnText(e.target.value)}
              rows={3}
              placeholder="Paste PGN with variations e.g. 1. e4 e5 2. Nf3 Nc6 (2... Nf6 3. Nxe5) 3. Bc4 *"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-base)] p-2 text-xs font-mono text-[var(--text-primary)] outline-none"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAddPgnBox(false)}
                className="rounded-md px-3 py-1 text-xs text-[var(--text-muted)]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleAppendPgn()}
                className="rounded-md bg-[var(--accent)] px-3 py-1 text-xs font-bold text-[#141310]"
              >
                Merge PGN into Tree
              </button>
            </div>
          </div>
        )}

        <div className="grid flex-1 min-h-0 grid-cols-1 lg:grid-cols-[minmax(0,1fr)_420px]">
          <div className="flex flex-col items-center justify-center p-4 lg:p-6 overflow-y-auto">
            <div className="w-full max-w-[min(640px,calc(100vh-190px))] shadow-[var(--shadow-board)] rounded-lg">
              <ChessBoard
                fen={builderFen}
                orientation={builderOrientation}
                lastMove={builderLastMove}
                interactive
                showCoordinates={prefs.showCoordinates}
                theme={prefs.boardTheme}
                shapes={builderShapes}
                onMove={(orig, dest) => void addMoveInBuilder(`${orig}${dest}`)}
              />
            </div>
          </div>

          <aside className="flex flex-col border-t lg:border-t-0 lg:border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] min-h-0">
            {/* Sidebar tabs */}
            <div className="grid grid-cols-3 border-b border-[var(--border-subtle)] bg-[#141310]">
              {(["explorer", "engine", "notes"] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setBuilderSideTab(tab)}
                  className={`py-2.5 text-[11px] font-bold uppercase tracking-wider border-b-2 transition ${
                    builderSideTab === tab
                      ? "border-[var(--accent)] text-[var(--text-primary)] bg-[var(--bg-surface)]"
                      : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                  }`}
                >
                  {tab}
                </button>
              ))}
            </div>

            {builderSideTab === "explorer" && (
              <div className="border-b border-[var(--border-subtle)] max-h-[280px] overflow-y-auto">
                <OpeningExplorer fen={builderFen} onPlayMove={(uci) => void addMoveInBuilder(uci)} />
              </div>
            )}

            {builderSideTab === "engine" && (
              <div className="border-b border-[var(--border-subtle)] p-3 flex flex-col gap-1.5">
                <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                  <span className="font-bold">SF18 Live</span>
                  <span className="tabular-nums text-[var(--green)]">
                    {engineDepth > 0 ? `depth ${engineDepth}` : engineSearching ? "…" : "—"}
                  </span>
                </div>
                {engineLines.slice(0, 3).map((line, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => void addMoveInBuilder(line.move)}
                    className="flex items-center gap-2 rounded-md border border-[var(--border-subtle)] bg-[#161512] px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                  >
                    <span className="w-12 rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-center font-mono text-[11px] font-bold">
                      {line.score >= 0 ? `+${(line.score / 100).toFixed(2)}` : (line.score / 100).toFixed(2)}
                    </span>
                    <span className="font-bold text-[var(--text-primary)]">{line.san}</span>
                    <span className="truncate text-[11px] text-[var(--text-muted)]">
                      {line.pv.split(" ").slice(1).join(" ")}
                    </span>
                  </button>
                ))}
              </div>
            )}

            {builderSideTab === "notes" && (
              <div className="border-b border-[var(--border-subtle)] p-3 flex flex-col gap-2">
                {currentNode ? (
                  <>
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-[var(--text-primary)]">
                        Move note: <span className="font-mono text-[var(--accent)]">{currentNode.move_san}</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleDeleteNode()}
                        className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] text-[var(--red)] hover:bg-[var(--red-dim)]"
                      >
                        <Trash2 className="h-3 w-3" /> Delete branch
                      </button>
                    </div>
                    <textarea
                      value={commentDraft}
                      onChange={(e) => setCommentDraft(e.target.value)}
                      rows={3}
                      placeholder="Explain the strategic idea or tactical trap here…"
                      className="w-full rounded-lg border border-[var(--border)] bg-[#141310] p-2 text-xs text-[var(--text-primary)] outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => void handleSaveComment()}
                      className="self-end rounded-md bg-[var(--accent)] px-3 py-1 text-xs font-bold text-[#141310]"
                    >
                      Save Note
                    </button>
                  </>
                ) : (
                  <div className="text-xs text-[var(--text-muted)]">Select a move in the tree to edit its note or delete its branch.</div>
                )}
              </div>
            )}

            <div className="flex items-center justify-between px-3 py-2 border-b border-[var(--border-subtle)] bg-[#171613]">
              <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                Repertoire Tree
              </span>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => setActivePath([])}
                  className="rounded border border-[var(--border)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  Start
                </button>
                <button
                  type="button"
                  onClick={() => setActivePath((p) => p.slice(0, -1))}
                  disabled={activePath.length === 0}
                  className="rounded border border-[var(--border)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)] disabled:opacity-35"
                >
                  Back
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto">
              {repNodes.length === 0 ? (
                <div className="p-6 text-center text-xs text-[var(--text-muted)]">
                  No moves yet. Play a move on the board or click a move in the Opening Explorer!
                </div>
              ) : (
                <MoveTree
                  rootNode={treeRoot}
                  activePath={activePath}
                  onSelectPath={(path) => setActivePath(path)}
                />
              )}
            </div>
          </aside>
        </div>
      </div>
    );
  }

  // ── RENDER: ACTIVE RECALL TRAINER (FSRS) ──────────────────────────────────
  if (subView === "trainer") {
    return (
      <div className="flex flex-1 flex-col min-h-0 bg-[var(--bg-base)]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setSubView("library")}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> Repertoires
            </button>
            <div className="text-sm font-bold text-[var(--text-primary)]">
              Active Recall Trainer {currentCard ? `· ${currentCard.repertoire_name}` : ""}
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {(["due", "new", "weak", "all"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => void startTraining(trainRepId, m)}
                className={`rounded-md border px-2.5 py-1 text-xs font-semibold capitalize transition ${
                  trainMode === m
                    ? "border-[var(--accent)]/40 bg-[var(--accent-dim)] text-[var(--accent)]"
                    : "border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                {m}
              </button>
            ))}
          </div>
        </div>

        {trainLoading ? (
          <div className="flex flex-1 items-center justify-center text-sm text-[var(--text-muted)]">
            Loading FSRS repertoire queue…
          </div>
        ) : trainCards.length === 0 || trainIdx >= trainCards.length || !currentCard ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-full border border-[var(--green)]/30 bg-[var(--green-dim)]">
              <CheckCircle2 className="h-8 w-8 text-[var(--green)]" />
            </div>
            <div>
              <h3 className="text-lg font-bold text-[var(--text-primary)]">
                {trainCards.length === 0 ? "Nothing due in this mode!" : "Repertoire session complete!"}
              </h3>
              <p className="mt-1 max-w-sm text-xs text-[var(--text-muted)]">
                {trainCards.length === 0
                  ? "Switch to 'New' or 'All' to drill more lines, or clone a curated opening."
                  : `You drilled ${trainCards.length} opening position(s) with FSRS scheduling.`}
              </p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => void startTraining(trainRepId, "all")}
                className="rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] px-4 py-2 text-xs font-semibold hover:bg-[var(--bg-hover)]"
              >
                Drill All Lines
              </button>
              <button
                type="button"
                onClick={() => setSubView("library")}
                className="rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-bold text-[#141310]"
              >
                Back to Library
              </button>
            </div>
          </div>
        ) : (
          <div className="grid flex-1 min-h-0 grid-cols-1 lg:grid-cols-[minmax(0,1fr)_380px]">
            <div className="flex flex-col items-center justify-start gap-3 p-4 lg:p-6 overflow-y-auto">
              <div className="flex w-full max-w-[min(640px,calc(100vh-220px))] items-center justify-between text-xs">
                <div className="flex items-center gap-2">
                  <span className="font-bold text-[var(--text-primary)]">
                    Card {trainIdx + 1} / {trainCards.length}
                  </span>
                  {currentCard.node.opening_name && (
                    <span className="rounded-full border border-[var(--border)] bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]">
                      {currentCard.node.opening_eco} · {currentCard.node.opening_name}
                    </span>
                  )}
                </div>
                <span
                  className={`rounded-md px-2.5 py-1 font-semibold ${
                    trainState === "wrong"
                      ? "bg-[var(--red-dim)] text-[var(--red)]"
                      : trainState === "rating"
                        ? "bg-[var(--green-dim)] text-[var(--green)]"
                        : "bg-[var(--accent-dim)] text-[var(--accent)]"
                  }`}
                >
                  {trainState === "wrong"
                    ? "Not your repertoire move — try again"
                    : trainState === "rating"
                      ? `Correct: ${currentCard.node.move_san}`
                      : `Play ${currentCard.repertoire_color}'s move`}
                </span>
              </div>

              <div className="w-full max-w-[min(640px,calc(100vh-220px))] shadow-[var(--shadow-board)] rounded-lg">
                <ChessBoard
                  fen={trainFen}
                  orientation={currentCard.repertoire_color}
                  lastMove={trainLastMove}
                  interactive={trainState === "playing"}
                  showCoordinates={prefs.showCoordinates}
                  theme={prefs.boardTheme}
                  highlightSquare={trainerHintSquare}
                  shapes={trainerShapes}
                  onMove={handleTrainerMove}
                />
              </div>

              {trainState !== "rating" ? (
                <div className="flex w-full max-w-[min(640px,calc(100vh-220px))] gap-2">
                  <button
                    type="button"
                    onClick={() => setTrainHintLevel((h) => (h < 2 ? ((h + 1) as 0 | 1 | 2) : 2))}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] px-3.5 py-2 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Lightbulb className="h-3.5 w-3.5 text-[var(--accent)]" />
                    {trainHintLevel === 0 ? "Hint (Piece)" : trainHintLevel === 1 ? "Hint (Arrow)" : "Arrow Shown"}
                  </button>
                  <button
                    type="button"
                    onClick={handleRevealTrainMove}
                    className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] px-4 py-2 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    Reveal Move
                  </button>
                </div>
              ) : (
                <div className="w-full max-w-[min(640px,calc(100vh-220px))] rounded-xl border border-[var(--green)]/30 bg-[var(--bg-surface)] p-3.5 flex flex-col gap-3">
                  {currentCard.node.comment && (
                    <div className="rounded-lg border border-[var(--border-subtle)] bg-[#141310] p-2.5 text-xs text-[var(--text-secondary)]">
                      {currentCard.node.comment}
                    </div>
                  )}
                  <div className="grid grid-cols-4 gap-2">
                    {FSRS_BUTTONS.map((btn) => (
                      <button
                        key={btn.key}
                        type="button"
                        onClick={() => void handleRateCard(btn.key)}
                        className={`flex flex-col items-center justify-center rounded-lg border py-2.5 px-2 transition ${btn.classes}`}
                      >
                        <span className="text-xs font-bold">{btn.label}</span>
                        <span className="text-[10px] opacity-80">
                          {currentCard.node.fsrs_previews?.[btn.key] ?? ""} [{btn.shortcut}]
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <aside className="border-t lg:border-t-0 lg:border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 flex flex-col gap-4">
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                  Line So Far
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {currentCard.line_moves.slice(0, -1).map((m, i) => (
                    <span
                      key={i}
                      className="rounded border border-[var(--border-subtle)] bg-[#141310] px-2 py-0.5 font-mono text-xs text-[var(--text-secondary)]"
                    >
                      {m.ply % 2 === 1 ? `${Math.ceil(m.ply / 2)}. ` : ""}
                      {m.move_san}
                    </span>
                  ))}
                  <span className="rounded border border-[var(--accent)]/40 bg-[var(--accent-dim)] px-2 py-0.5 font-mono text-xs font-bold text-[var(--accent)]">
                    {trainState === "rating" ? currentCard.node.move_san : "?"}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[#141310] p-2.5">
                  <div className="text-[10px] uppercase text-[var(--text-muted)]">Reps</div>
                  <div className="mt-0.5 text-base font-bold">{currentCard.node.fsrs_reps}</div>
                </div>
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[#141310] p-2.5">
                  <div className="text-[10px] uppercase text-[var(--text-muted)]">Stability</div>
                  <div className="mt-0.5 text-base font-bold">
                    {currentCard.node.fsrs_stability > 0
                      ? `${currentCard.node.fsrs_stability.toFixed(1)}d`
                      : "New"}
                  </div>
                </div>
              </div>
            </aside>
          </div>
        )}
      </div>
    );
  }

  // ── RENDER: OPENING MISTAKES EXPLORER ─────────────────────────────────────
  if (subView === "mistakes") {
    return (
      <div className="flex flex-1 flex-col gap-4 p-5 max-w-6xl w-full mx-auto overflow-y-auto">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setSubView("library")}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> Repertoires
            </button>
            <div>
              <h2 className="text-lg font-bold text-[var(--text-primary)]">
                Opening Mistakes (Moves 1–15)
              </h2>
              <p className="text-xs text-[var(--text-muted)]">
                Exact opening blunders from your games. Inspect the mistake, drill it, or save the fix directly into your repertoire.
              </p>
            </div>
          </div>

          {onDrillPuzzles && (
            <button
              type="button"
              onClick={() =>
                onDrillPuzzles({
                  phase: "opening",
                  opening: mistakeOpening,
                  color: mistakeColor,
                  mode: "mixed",
                })
              }
              className="rounded-lg bg-[var(--green)] px-4 py-2 text-xs font-extrabold text-[#111] hover:brightness-110"
            >
              Drill Opening Puzzles
            </button>
          )}
        </div>

        {/* Summary & Filters */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {(["all", "white", "black"] as const).map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => {
                  setMistakeColor(c);
                  void loadMistakes({ color: c });
                }}
                className={`rounded-lg border px-2.5 py-1 text-xs font-semibold capitalize ${
                  mistakeColor === c
                    ? "border-[var(--accent)]/45 bg-[var(--accent-dim)] text-[var(--accent)]"
                    : "border-[var(--border)] text-[var(--text-muted)]"
                }`}
              >
                {c === "all"
                  ? `All (${mistakesSummary?.colorCounts?.all ?? mistakesSummary?.total ?? 0})`
                  : c === "white"
                    ? `White (${mistakesSummary?.colorCounts?.white ?? mistakesSummary?.whiteCount ?? 0})`
                    : `Black (${mistakesSummary?.colorCounts?.black ?? mistakesSummary?.blackCount ?? 0})`}
              </button>
            ))}

            <select
              value={mistakeOpening}
              onChange={(e) => {
                const v = e.target.value;
                setMistakeOpening(v);
                void loadMistakes({ opening: v });
              }}
              className="max-w-[230px] rounded-lg border border-[var(--border)] bg-[#141310] px-2.5 py-1 text-xs"
            >
              <option value="all">All Openings</option>
              {(mistakesSummary?.topOpenings ?? []).map((o) => (
                <option key={o.name} value={o.name}>
                  {o.eco ? `${o.eco} · ` : ""}
                  {o.name} ({o.count})
                </option>
              ))}
            </select>
          </div>

          <select
            value={mistakeSort}
            onChange={(e) => {
              const s = e.target.value === "recent" ? "recent" : "severity";
              setMistakeSort(s);
              void loadMistakes({ sort: s });
            }}
            className="rounded-lg border border-[var(--border)] bg-[#141310] px-2.5 py-1 text-xs"
          >
            <option value="severity">Biggest Eval Drop</option>
            <option value="recent">Most Recent</option>
          </select>
        </div>

        {/* Quick opening family chips */}
        {mistakesSummary && mistakesSummary.topOpenings.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {mistakesSummary.topOpenings.slice(0, 10).map((o) => {
              const active = mistakeOpening === o.name;
              return (
                <button
                  key={o.name}
                  type="button"
                  onClick={() => {
                    const next = active ? "all" : o.name;
                    setMistakeOpening(next);
                    void loadMistakes({ opening: next });
                  }}
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                    active
                      ? "border-[var(--accent)] bg-[var(--accent-dim)] text-[var(--accent)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border)]"
                  }`}
                >
                  {o.name} · <span className="text-[var(--orange)]">{o.count}</span>
                </button>
              );
            })}
          </div>
        )}

        {mistakesLoading ? (
          <div className="py-12 text-center text-sm text-[var(--text-muted)]">
            Loading your opening errors…
          </div>
        ) : mistakes.length === 0 ? (
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-8 text-center text-xs text-[var(--text-muted)]">
            No opening mistakes match the current filters.
          </div>
        ) : (
          <div className="grid gap-2.5">
            {mistakes.map((m) => (
              <div
                key={m.puzzle_id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 hover:border-[var(--border)]"
              >
                <div className="flex flex-col gap-1 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="rounded bg-[var(--orange-dim)] px-2 py-0.5 text-[10px] font-bold uppercase text-[var(--orange)]">
                      Move {m.move_number} · {m.player_color}
                    </span>
                    <span className="rounded bg-[var(--red-dim)] px-2 py-0.5 font-mono text-[10px] font-bold text-[var(--red)]">
                      -{(m.eval_drop / 100).toFixed(2)}p
                    </span>
                    {m.opening_name && (
                      <span className="font-bold text-[var(--text-primary)] truncate">
                        {m.opening_eco ? `${m.opening_eco} · ` : ""}
                        {m.opening_name}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-[var(--text-secondary)]">
                    vs <b>{m.opponent}</b> ({m.game_result}) — Played{" "}
                    <span className="font-mono font-bold text-[var(--red)]">{m.blunder_san}</span>{" "}
                    instead of best{" "}
                    <span className="font-mono font-bold text-[var(--green)]">{m.solution_san}</span>
                    <span className="ml-2 text-[11px] text-[var(--text-muted)]">
                      · {new Date(m.played_at).toLocaleDateString()}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  {m.fix_pgn && (
                    <button
                      type="button"
                      disabled={addedMistakeIds.has(m.puzzle_id)}
                      onClick={() => void handleAddMistakeToRepertoire(m)}
                      className="rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-dim)] px-2.5 py-1.5 text-[11px] font-bold text-[var(--accent)] hover:bg-[var(--accent)]/25 disabled:opacity-50"
                    >
                      {addedMistakeIds.has(m.puzzle_id) ? "Saved to Rep" : "+ Add Line"}
                    </button>
                  )}
                  {onDrillPuzzles && (
                    <button
                      type="button"
                      onClick={() =>
                        onDrillPuzzles({
                          phase: "opening",
                          opening: m.opening_family,
                          color: m.player_color,
                        })
                      }
                      className="rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      Drill Opening
                    </button>
                  )}
                  {onOpenGameReview && (
                    <button
                      type="button"
                      onClick={() =>
                        onOpenGameReview({
                          gameId: m.game_id,
                          reviewIndex: m.ply,
                          sidebarTab: "report",
                          viewerColor: m.player_color,
                        })
                      }
                      className="rounded-lg border border-[var(--green)]/40 bg-[var(--green-dim)] px-2.5 py-1.5 text-[11px] font-bold text-[var(--green)] hover:bg-[var(--green)]/25"
                    >
                      Review Move
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // ── RENDER: OPENING LEAKS ─────────────────────────────────────────────────
  if (subView === "leaks") {
    return (
      <div className="flex flex-1 flex-col gap-4 p-5 max-w-6xl w-full mx-auto overflow-y-auto">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setSubView("library")}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> Repertoires
            </button>
            <div>
              <h2 className="text-lg font-bold text-[var(--text-primary)]">
                Opening Leaks in Your Real Games
              </h2>
              <p className="text-xs text-[var(--text-muted)]">
                Positions where your repertoire had a prepared move, but you deviated in a real game.
              </p>
            </div>
          </div>
        </div>

        {leaksLoading ? (
          <div className="py-12 text-center text-sm text-[var(--text-muted)]">
            Scanning your recent games against your repertoires…
          </div>
        ) : leaks.length === 0 ? (
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-8 text-center">
            <p className="text-sm font-semibold text-[var(--text-primary)]">
              No opening leaks detected!
            </p>
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              Either your recent games followed your prep cleanly, or you need to link your username / add a repertoire first.
            </p>
          </div>
        ) : (
          <div className="grid gap-2.5">
            {leaks.map((leak, idx) => (
              <div
                key={`${leak.game_id}-${idx}`}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 hover:border-[var(--border)]"
              >
                <div className="flex flex-col gap-1">
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-[var(--orange-dim)] px-2 py-0.5 text-[10px] font-bold text-[var(--orange)]">
                      Move {leak.move_number} ({leak.repertoire_color})
                    </span>
                    <span className="font-bold text-[var(--text-primary)]">
                      {leak.repertoire_name}
                    </span>
                    {leak.opening_name && (
                      <span className="text-xs text-[var(--text-muted)]">· {leak.opening_name}</span>
                    )}
                  </div>
                  <div className="text-xs text-[var(--text-secondary)]">
                    vs <b>{leak.opponent}</b> ({leak.game_result}) — You played{" "}
                    <span className="font-mono font-bold text-[var(--red)]">{leak.played_san}</span>{" "}
                    instead of prepared{" "}
                    <span className="font-mono font-bold text-[var(--green)]">
                      {leak.expected_san}
                    </span>
                  </div>
                </div>
                {onOpenGameReview && (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenGameReview({
                        gameId: leak.game_id,
                        reviewIndex: leak.ply,
                        sidebarTab: "engine",
                        viewerColor: leak.repertoire_color,
                      })
                    }
                    className="rounded-lg border border-[var(--green)]/40 bg-[var(--green-dim)] px-3 py-1.5 text-xs font-bold text-[var(--green)] hover:bg-[var(--green)]/25"
                  >
                    Open in Review
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // ── RENDER: LIBRARY (MAIN VIEW) ───────────────────────────────────────────
  const totalDueRep = repertoires.reduce((s, r) => s + (r.due_count ?? 0), 0);

  return (
    <div className="flex flex-1 flex-col gap-6 p-5 max-w-6xl w-full mx-auto overflow-y-auto">
      {/* Top action bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
        <div>
          <h1 className="text-xl font-extrabold text-[var(--text-primary)]">
            Opening Repertoire &amp; Opening Mistakes
          </h1>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            Build trees from your own games or PGNs, review exact opening errors, and spot prep deviations.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadMistakes()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--red)]/35 bg-[var(--red-dim)] px-3.5 py-2 text-xs font-bold text-[var(--red)] hover:bg-[var(--red)]/25"
          >
            Opening Mistakes
          </button>
          <button
            type="button"
            onClick={() => void loadLeaks()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--orange)]/35 bg-[var(--orange-dim)] px-3.5 py-2 text-xs font-bold text-[var(--orange)] hover:bg-[var(--orange)]/25"
          >
            <AlertTriangle className="h-3.5 w-3.5" /> Prep Leaks
          </button>
          <button
            type="button"
            onClick={() => {
              setCreateTab("from-games");
              setShowCreateModal(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-dim)] px-3.5 py-2 text-xs font-bold text-[var(--accent)] hover:bg-[var(--accent)]/25"
          >
            From My Games
          </button>
          <button
            type="button"
            onClick={() => {
              setCreateTab("custom");
              setShowCreateModal(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] px-3.5 py-2 text-xs font-bold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <Plus className="h-3.5 w-3.5" /> New / Import
          </button>
          <button
            type="button"
            onClick={() => void startTraining("", "due")}
            disabled={repertoires.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--green)] px-4 py-2 text-xs font-extrabold text-[#111] hover:brightness-110 disabled:opacity-40"
          >
            <Flame className="h-3.5 w-3.5" /> Train Due ({totalDueRep})
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="rounded-lg border border-[var(--accent)]/30 bg-[var(--accent-dim)] px-3.5 py-2 text-xs font-semibold text-[var(--accent)]">
          {statusMsg}
        </div>
      )}

      {/* My Repertoires */}
      <section className="flex flex-col gap-3">
        <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
          My Repertoires ({repertoires.length})
        </h2>
        {loading ? (
          <div className="py-8 text-xs text-[var(--text-muted)]">Loading repertoires…</div>
        ) : repertoires.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--bg-surface)] p-7 text-center">
            <p className="text-sm font-semibold text-[var(--text-primary)]">
              You don&apos;t have any repertoires yet
            </p>
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              Clone any opening from the Curated Library below, or import a Lichess Study / PGN!
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {repertoires.map((rep) => {
              const total = Math.max(1, rep.trainable_moves ?? 0);
              const masteryPct = Math.round(((rep.mastered_count ?? 0) / total) * 100);
              return (
                <div
                  key={rep.id}
                  className="flex flex-col justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 hover:border-[var(--border)] transition"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                          rep.color === "white"
                            ? "bg-[#eae6df] text-[#141310]"
                            : "bg-[#282522] text-[#eae6df] border border-[var(--border)]"
                        }`}
                      >
                        {rep.color}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleDeleteRepertoire(rep)}
                        className="text-[var(--text-muted)] hover:text-[var(--red)] p-1"
                        title="Delete repertoire"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <h3 className="mt-2 font-bold text-sm text-[var(--text-primary)]">{rep.name}</h3>
                    {rep.description && (
                      <p className="mt-0.5 text-xs text-[var(--text-muted)] line-clamp-2">
                        {rep.description}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                      <span>{rep.trainable_moves ?? 0} user moves</span>
                      <span className="font-semibold text-[var(--accent)]">
                        {rep.due_count ?? 0} due · {masteryPct}% mastered
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#2a2723]">
                      <div
                        style={{ width: `${masteryPct}%` }}
                        className="h-full bg-gradient-to-r from-[var(--green)] to-[var(--accent)]"
                      />
                    </div>
                    <div className="mt-1 grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => void openBuilder(rep)}
                        className="rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        Edit Tree
                      </button>
                      <button
                        type="button"
                        onClick={() => void startTraining(rep.id, "due")}
                        className="rounded-lg border border-[var(--green)]/40 bg-[var(--green-dim)] py-1.5 text-xs font-bold text-[var(--green)] hover:bg-[var(--green)]/25"
                      >
                        Train ({rep.due_count ?? 0})
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Starter Opening Templates */}
      <section className="flex flex-col gap-3">
        <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
          Starter Opening Templates
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {curated.map((c) => (
            <div
              key={c.slug}
              className="flex flex-col justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[#161512] p-4"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                        c.color === "white"
                          ? "bg-[#eae6df] text-[#141310]"
                          : "bg-[#282522] text-[#eae6df] border border-[var(--border)]"
                      }`}
                    >
                      {c.color}
                    </span>
                    <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--accent)]">
                      {c.eco}
                    </span>
                  </div>
                  <span className="text-[10px] font-semibold text-[var(--text-muted)]">{c.level}</span>
                </div>
                <h3 className="mt-2 font-bold text-sm text-[var(--text-primary)]">{c.name}</h3>
                <p className="mt-1 text-xs text-[var(--text-muted)]">{c.description}</p>
              </div>
              <button
                type="button"
                onClick={() => void handleCloneCurated(c.slug)}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--accent)]/35 bg-[var(--accent-dim)] py-1.5 text-xs font-bold text-[var(--accent)] hover:bg-[var(--accent)]/25"
              >
                <Download className="h-3.5 w-3.5" /> Add to My Repertoire
              </button>
            </div>
          ))}
        </div>
      </section>

      {/* Create / Import Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-lg)] flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-[var(--text-primary)]">
                Create or Import Repertoire
              </h3>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                Close
              </button>
            </div>

            <div className="grid grid-cols-4 gap-1 rounded-lg bg-[#141310] p-1 border border-[var(--border-subtle)]">
              {(
                [
                  { id: "custom", label: "Blank Tree" },
                  { id: "from-games", label: "My Games" },
                  { id: "pgn", label: "PGN" },
                  { id: "lichess", label: "Lichess Study" },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setCreateTab(t.id)}
                  className={`rounded-md py-1.5 text-[11px] font-semibold ${
                    createTab === t.id
                      ? "bg-[var(--bg-elevated)] text-[var(--text-primary)]"
                      : "text-[var(--text-muted)]"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="flex flex-col gap-3">
              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2">
                  <label className="text-[11px] font-semibold text-[var(--text-muted)]">Name</label>
                  <input
                    type="text"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="e.g. My Sicilian Najdorf"
                    className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[#141310] px-3 py-2 text-xs text-[var(--text-primary)] outline-none"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-semibold text-[var(--text-muted)]">Side</label>
                  <div className="mt-1 grid grid-cols-2 gap-1 rounded-lg bg-[#141310] p-1 border border-[var(--border)]">
                    {(["white", "black"] as const).map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setNewColor(c)}
                        className={`rounded py-1 text-[11px] font-bold capitalize ${
                          newColor === c
                            ? "bg-[var(--accent)] text-[#141310]"
                            : "text-[var(--text-muted)]"
                        }`}
                      >
                        {c}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div>
                <label className="text-[11px] font-semibold text-[var(--text-muted)]">
                  Description (optional)
                </label>
                <input
                  type="text"
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder="Key plans or target rating range…"
                  className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[#141310] px-3 py-2 text-xs text-[var(--text-primary)] outline-none"
                />
              </div>

              {createTab === "from-games" && (
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[#141310] p-3 text-xs text-[var(--text-secondary)]">
                  Scans up to 400 of your recent <b>{newColor}</b> games and builds a frequency-filtered opening tree from your most-played lines (first 6 full moves).
                </div>
              )}

              {createTab === "pgn" && (
                <div>
                  <label className="text-[11px] font-semibold text-[var(--text-muted)]">
                    Paste PGN (supports nested variations and comments)
                  </label>
                  <textarea
                    rows={5}
                    value={newPgn}
                    onChange={(e) => setNewPgn(e.target.value)}
                    placeholder="1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 *"
                    className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[#141310] p-2.5 font-mono text-xs text-[var(--text-primary)] outline-none"
                  />
                </div>
              )}

              {createTab === "lichess" && (
                <div>
                  <label className="text-[11px] font-semibold text-[var(--text-muted)]">
                    Lichess Study URL or 8-char ID (must be public/unlisted)
                  </label>
                  <input
                    type="text"
                    value={newStudyUrl}
                    onChange={(e) => setNewStudyUrl(e.target.value)}
                    placeholder="https://lichess.org/study/abcd1234"
                    className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[#141310] px-3 py-2 text-xs text-[var(--text-primary)] outline-none"
                  />
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="rounded-lg border border-[var(--border)] px-4 py-2 text-xs font-semibold text-[var(--text-secondary)]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={creating}
                onClick={() => void handleCreateSubmit()}
                className="rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-bold text-[#141310] disabled:opacity-50"
              >
                {creating ? "Creating…" : "Create Repertoire"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
