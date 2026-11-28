import { Chess } from "chess.js";
import type {
  HabitWarning,
  RepertoireLineDrill,
  RepertoireLineDrillStep,
  RepertoireNode,
  TimeControlCategory,
} from "@/types";

export function normalizeFen4(fen: string): string {
  return fen.split(" ").slice(0, 4).join(" ");
}

export function formatEvalDropLabel(evalDrop: number, isMate?: boolean): string {
  if (isMate || evalDrop >= 9000) return "Mate";
  return `-${(Math.min(evalDrop, 1200) / 100).toFixed(2)}p`;
}



export function classifyTimeControl(tc: string): Exclude<TimeControlCategory, "all"> | null {
  const m = tc.trim().match(/^(\d+)(?:\+(\d+))?$/);
  if (!m) return null;
  const base = parseInt(m[1], 10);
  const inc = m[2] ? parseInt(m[2], 10) : 0;
  const totalSec = base + inc * 40;
  if (totalSec < 180) return "bullet";
  if (totalSec < 600) return "blitz";
  return "rapid";
}

export function evaluateOpeningHabit(params: {
  ply: number;
  moveSan: string;
  moveUci: string;
  games: number;
  winRate: number;
  blunder?: { solutionSan: string; drop: number } | null;
}): HabitWarning | null {
  if (params.blunder && params.blunder.drop >= 120) {
    return {
      ply: params.ply,
      moveSan: params.moveSan,
      moveUci: params.moveUci,
      games: params.games,
      winRate: params.winRate,
      suggestedSan: params.blunder.solutionSan,
      reason: `Repeated mistake (-${(params.blunder.drop / 100).toFixed(2)}p); engine suggests ${params.blunder.solutionSan}`,
    };
  }
  if (params.games >= 5 && params.winRate < 40) {
    return {
      ply: params.ply,
      moveSan: params.moveSan,
      moveUci: params.moveUci,
      games: params.games,
      winRate: params.winRate,
      reason: `Low winrate (${params.winRate}% across ${params.games} games)`,
    };
  }
  return null;
}

export function buildRepertoireLineDrillsFromNodes(params: {
  repertoire: { id: string; name: string; color: "white" | "black" };
  nodes: RepertoireNode[];
  mode: "due" | "new" | "weak" | "all";
  nowMs?: number;
  shuffle?: boolean;
}): RepertoireLineDrill[] {
  const nowMs = params.nowMs ?? Date.now();
  const isNodeTargeted = (n: RepertoireNode): boolean => {
    if (!n.is_user_move) return false;
    if (params.mode === "all") return true;
    if (params.mode === "new") return n.times_seen === 0;
    if (params.mode === "weak") {
      const acc = n.times_seen > 0 ? n.times_correct / n.times_seen : 1;
      return n.times_seen > 0 && (n.fsrs_lapses > 0 || n.fsrs_difficulty >= 7 || acc < 0.85);
    }
    return n.times_seen === 0 || !n.srs_due_at || new Date(n.srs_due_at).getTime() <= nowMs;
  };

  const childrenByParent4 = new Map<string, RepertoireNode[]>();
  for (const n of params.nodes) {
    const p4 = normalizeFen4(n.parent_fen);
    const list = childrenByParent4.get(p4) ?? [];
    list.push(n);
    childrenByParent4.set(p4, list);
  }

  const linesForRep: RepertoireLineDrill[] = [];
  const startFen4 = normalizeFen4(new Chess().fen());

  const dfs = (parentFen4: string, path: RepertoireLineDrillStep[], visitedIds: Set<string>) => {
    if (linesForRep.length >= 160 || path.length >= 40) return;
    const children = childrenByParent4.get(parentFen4) ?? [];
    const unvisited = children.filter((c) => !visitedIds.has(c.id));
    if (unvisited.length === 0) {
      if (path.length === 0) return;
      if (!path.some((s) => s.node.is_user_move)) return;
      const dueCount = path.filter((s) => isNodeTargeted(s.node)).length;
      if (params.mode !== "all" && !params.shuffle && dueCount === 0) return;
      const lastWithOpening = [...path].reverse().find((s) => s.node.opening_name);
      linesForRep.push({
        id: `${params.repertoire.id}:${path[path.length - 1].node.id}`,
        repertoire_id: params.repertoire.id,
        repertoire_name: params.repertoire.name,
        repertoire_color: params.repertoire.color,
        opening_name: lastWithOpening?.node.opening_name ?? null,
        due_user_moves: dueCount,
        steps: path,
      });
      return;
    }
    for (const child of unvisited) {
      visitedIds.add(child.id);
      dfs(normalizeFen4(child.fen), [...path, { node: child, fenBefore: child.parent_fen }], visitedIds);
      visitedIds.delete(child.id);
    }
  };

  dfs(startFen4, [], new Set<string>());
  return linesForRep;
}
