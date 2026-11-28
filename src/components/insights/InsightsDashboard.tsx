"use client";

import { useEffect, useState } from "react";
import { Flame } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { getClientAuthHeaders } from "@/lib/supabase";
import { getAllViewerUsernames, readLinkedAccounts } from "@/lib/linkedAccounts";
import { MOTIF_META } from "@/lib/motifs";
import type { GameResult, InsightsData, PuzzlePhase, PuzzleTrainingMode, TimeControlCategory } from "@/types";

interface InsightsDashboardProps {
  onDrillPuzzles: (filter: {
    mode?: PuzzleTrainingMode;
    phase?: PuzzlePhase | "all";
    motif?: string;
    opening?: string;
    color?: "white" | "black" | "all";
  }) => void;
  onBrowseGames: (filter: {
    opening?: string;
    result?: GameResult | "all";
    color?: "white" | "black" | "all";
  }) => void;
  onOpenOpeningMistakes: (filter?: { opening?: string; color?: "white" | "black" | "all" }) => void;
}

const insightsCache = new Map<string, InsightsData>();

function RatingTrendChart({ points }: { points: Array<{ date: string; rating: number; games: number }> }) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  if (points.length < 2) {
    return (
      <div className="text-xs text-[var(--text-muted)]">
        Link your username and sync more rated games to plot your rating progression.
      </div>
    );
  }
  const ratings = points.map((p) => p.rating);
  const minR = Math.min(...ratings);
  const maxR = Math.max(...ratings);
  const span = Math.max(20, maxR - minR);
  const latest = ratings[ratings.length - 1];
  const first = ratings[0];
  const delta = latest - first;
  const w = 520;
  const h = 110;
  const coords = points.map((p, i) => {
    const xPct = (i / Math.max(1, points.length - 1)) * 100;
    const x = (xPct / 100) * w;
    const y = h - 10 - ((p.rating - minR) / span) * (h - 22);
    const yPct = (y / h) * 100;
    return { x, y, xPct, yPct, p };
  });
  const poly = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
  const area = `0,${h} ${poly} ${w},${h}`;
  const hovered = hoverIdx !== null ? coords[hoverIdx] : null;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
        <div className="flex items-baseline gap-2">
          <span className="text-2xl font-extrabold tabular-nums text-[var(--text-primary)]">
            {hovered ? hovered.p.rating : latest}
          </span>
          <span className={`font-bold tabular-nums ${delta >= 0 ? "text-[var(--green)]" : "text-[var(--red)]"}`}>
            {delta >= 0 ? `+${delta}` : delta}
          </span>
          <span className="text-[11px] text-[var(--text-muted)]">
            {hovered ? `${hovered.p.date} · ${hovered.p.games} games` : `since ${points[0].date}`}
          </span>
        </div>
        <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
          Low {minR} · Peak {maxR}
        </span>
      </div>
      <div
        className="relative w-full h-28 select-none"
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const relX = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
          setHoverIdx(Math.round(relX * (coords.length - 1)));
        }}
        onMouseLeave={() => setHoverIdx(null)}
      >
        <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="w-full h-full block overflow-visible">
          <line x1="0" y1={h * 0.25} x2={w} y2={h * 0.25} stroke="rgba(255,255,255,0.06)" strokeWidth="1" vectorEffect="nonScalingStroke" />
          <line x1="0" y1={h * 0.5} x2={w} y2={h * 0.5} stroke="rgba(255,255,255,0.06)" strokeWidth="1" vectorEffect="nonScalingStroke" />
          <line x1="0" y1={h * 0.75} x2={w} y2={h * 0.75} stroke="rgba(255,255,255,0.06)" strokeWidth="1" vectorEffect="nonScalingStroke" />
          <polygon points={area} fill="var(--green)" opacity="0.14" />
          <polyline
            fill="none"
            stroke="var(--green)"
            strokeWidth="2.2"
            strokeLinejoin="round"
            vectorEffect="nonScalingStroke"
            points={poly}
          />
        </svg>
        {hovered && (
          <>
            <div
              className="pointer-events-none absolute top-0 bottom-0 w-px bg-[var(--text-muted)]/60"
              style={{ left: `${hovered.xPct}%` }}
            />
            <div
              className="pointer-events-none absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--bg-surface)] bg-[var(--green)]"
              style={{ left: `${hovered.xPct}%`, top: `${hovered.yPct}%` }}
            />
          </>
        )}
      </div>
    </div>
  );
}

export default function InsightsDashboard({
  onDrillPuzzles,
  onBrowseGames,
  onOpenOpeningMistakes,
}: InsightsDashboardProps) {
  const { userId } = useAuth();
  const [timeControl, setTimeControl] = useState<TimeControlCategory>("all");
  const initialCacheKey = `${userId ?? "anon"}|${getAllViewerUsernames(readLinkedAccounts()).join(",")}|all`;
  const [data, setData] = useState<InsightsData | null>(() => insightsCache.get(initialCacheKey) ?? null);
  const [loading, setLoading] = useState(() => !insightsCache.has(initialCacheKey));
  const [reloadTick, setReloadTick] = useState(0);
  const [hoveredHeatCell, setHoveredHeatCell] = useState<{ iso: string; count: number } | null>(null);

  useEffect(() => {
    const onRefresh = () => setReloadTick((n) => n + 1);
    window.addEventListener("chessrecall:progress-updated", onRefresh);
    window.addEventListener("focus", onRefresh);
    return () => {
      window.removeEventListener("chessrecall:progress-updated", onRefresh);
      window.removeEventListener("focus", onRefresh);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      const viewers = getAllViewerUsernames(readLinkedAccounts()).join(",");
      const key = `${userId ?? "anon"}|${viewers}|${timeControl}`;
      const hit = insightsCache.get(key);
      if (hit) {
        setData(hit);
        setLoading(false);
      } else {
        setLoading(true);
      }
      try {
        const res = await fetch(
          `/api/insights?viewers=${encodeURIComponent(viewers)}&timeControl=${timeControl}`,
          { headers: await getClientAuthHeaders() }
        );
        if (!res.ok) return;
        const json = (await res.json()) as { insights?: InsightsData };
        if (!cancelled && json.insights) {
          insightsCache.set(key, json.insights);
          setData(json.insights);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [reloadTick, timeControl, userId]);

  if (loading && !data) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-sm text-[var(--text-muted)]">
        Loading analytics…
      </div>
    );
  }

  if (!data) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
        <div className="text-sm text-[var(--text-muted)]">Could not load insights.</div>
        <button
          type="button"
          onClick={() => setReloadTick((n) => n + 1)}
          className="rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] px-4 py-2 text-xs font-semibold"
        >
          Retry
        </button>
      </div>
    );
  }

  const maxForecast = Math.max(
    1,
    ...data.forecast.map((f) => f.puzzlesDue + f.repertoireDue)
  );
  const activityByDate = new Map(data.activityHeatmap.map((a) => [a.date, a]));
  const last84Days = Array.from({ length: 84 }, (_, idx) => {
    const d = new Date(Date.now() - (83 - idx) * 86_400_000);
    const iso = d.toISOString().slice(0, 10);
    return { iso, entry: activityByDate.get(iso) ?? null };
  });
  const startDowMonFirst =
    (new Date(`${last84Days[0].iso}T00:00:00Z`).getUTCDay() + 6) % 7;
  const heatmapCells: Array<{ iso: string; count: number } | null> = [
    ...Array.from({ length: startDowMonFirst }, () => null),
    ...last84Days.map((d) => ({ iso: d.iso, count: d.entry?.count ?? 0 })),
  ];

  const totalClockBlunders =
    data.timeTrouble.lowClockBlunders + data.timeTrouble.normalClockBlunders;
  const lowClockPct =
    totalClockBlunders > 0
      ? Math.round((data.timeTrouble.lowClockBlunders / totalClockBlunders) * 100)
      : 0;

  const wStats = data.summary.whiteStats;
  const bStats = data.summary.blackStats;

  return (
    <div className="flex flex-1 flex-col gap-5 p-4 sm:p-6 max-w-6xl w-full mx-auto overflow-y-auto">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold text-[var(--text-primary)]">
            Performance &amp; Retention Analytics
          </h1>
          <p className="text-xs text-[var(--text-muted)]">
            Click any opening, phase, or motif below to inspect errors or drill directly.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-[var(--border)] bg-[#141310] p-0.5 text-xs">
            {(["all", "bullet", "blitz", "rapid"] as const).map((tc) => (
              <button
                key={tc}
                type="button"
                onClick={() => setTimeControl(tc)}
                className={`rounded-md px-2.5 py-1 text-[11px] font-bold capitalize transition ${
                  timeControl === tc
                    ? "bg-[var(--bg-elevated)] text-[var(--accent)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                {tc}
              </button>
            ))}
          </div>

          {(wStats || bStats) && (
            <div className="flex flex-wrap gap-2 text-xs">
              {wStats && wStats.games > 0 && (
                <button
                  type="button"
                  onClick={() => onBrowseGames({ color: "white" })}
                  className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] px-3 py-1.5 hover:border-[var(--accent)] transition"
                  title="Browse White games"
                >
                  <span className="h-2.5 w-2.5 rounded-full bg-[#eae6df]" />
                  <span className="font-bold">White:</span>
                  <span className="text-[var(--green)] font-bold">
                    {Math.round((wStats.wins / wStats.games) * 100)}% WR
                  </span>
                  <span className="text-[var(--text-muted)]">({wStats.games}g)</span>
                </button>
              )}
              {bStats && bStats.games > 0 && (
                <button
                  type="button"
                  onClick={() => onBrowseGames({ color: "black" })}
                  className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] px-3 py-1.5 hover:border-[var(--accent)] transition"
                  title="Browse Black games"
                >
                  <span className="h-2.5 w-2.5 rounded-full bg-[#2a2723] border border-[var(--border)]" />
                  <span className="font-bold">Black:</span>
                  <span className="text-[var(--green)] font-bold">
                    {Math.round((bStats.wins / bStats.games) * 100)}% WR
                  </span>
                  <span className="text-[var(--text-muted)]">({bStats.games}g)</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Rating Trend */}
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
            Rating Progression ({timeControl === "all" ? "All Time Controls" : timeControl})
          </span>
          <span className="text-[11px] text-[var(--text-muted)]">
            {data.summary.totalGames.toLocaleString()} games · {data.summary.avgAccuracy !== null ? `${data.summary.avgAccuracy}% avg acc` : `${Math.round((data.summary.wins / Math.max(1, data.summary.totalGames)) * 100)}% WR`}
          </span>
        </div>
        <RatingTrendChart points={data.ratingHistory ?? []} />
      </div>

      {/* Heatmap + Forecast row */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <div className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
              12-Week Study Activity
            </div>
            <div className="flex items-center gap-1 text-xs font-bold text-[var(--orange)]">
              <Flame className="h-3.5 w-3.5" /> {data.summary.streakDays}d streak
            </div>
          </div>

          <div className="grid grid-flow-col grid-rows-7 gap-1.5 overflow-x-auto pb-1">
            {heatmapCells.map((cell, i) => {
              if (!cell) {
                return <div key={`pad-${i}`} className="h-3.5 w-3.5 sm:h-4 sm:w-4" />;
              }
              const count = cell.count;
              const bg =
                count === 0
                  ? "bg-[#24221e]"
                  : count < 5
                    ? "bg-[#43612b]"
                    : count < 15
                      ? "bg-[#65913e]"
                      : "bg-[#89c454]";
              return (
                <div
                  key={cell.iso}
                  title={`${cell.iso}: ${count} review${count === 1 ? "" : "s"}`}
                  onMouseEnter={() => setHoveredHeatCell({ iso: cell.iso, count })}
                  onMouseLeave={() => setHoveredHeatCell(null)}
                  className={`h-3.5 w-3.5 sm:h-4 sm:w-4 rounded-sm ${bg} border border-white/[0.04] transition hover:scale-110`}
                />
              );
            })}
          </div>
          <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
            <span>
              {hoveredHeatCell
                ? `${hoveredHeatCell.iso}: ${hoveredHeatCell.count} review${hoveredHeatCell.count === 1 ? "" : "s"}`
                : "12 weeks ago"}
            </span>
            <span>{data.summary.reviewedToday} reviews today</span>
          </div>
        </div>

        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <div className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
              14-Day Review Forecast
            </div>
            <span className="text-[11px] text-[var(--text-muted)]">Puzzles + Repertoire</span>
          </div>

          <div className="flex items-end gap-1.5 h-32 pt-2">
            {data.forecast.map((f) => {
              const puzH = Math.round((f.puzzlesDue / maxForecast) * 100);
              const repH = Math.round((f.repertoireDue / maxForecast) * 100);
              return (
                <div
                  key={f.dayOffset}
                  title={`${f.label}: ${f.puzzlesDue} puzzles, ${f.repertoireDue} repertoire`}
                  className="flex flex-1 flex-col items-center gap-1 h-full justify-end"
                >
                  <div className="flex w-full flex-col justify-end flex-1 gap-[1px]">
                    {f.repertoireDue > 0 && (
                      <div
                        style={{ height: `${Math.max(6, repH)}%` }}
                        className="w-full rounded-t-sm bg-[var(--accent)]"
                      />
                    )}
                    {f.puzzlesDue > 0 && (
                      <div
                        style={{ height: `${Math.max(6, puzH)}%` }}
                        className="w-full rounded-t-sm bg-[var(--green)]"
                      />
                    )}
                    {f.puzzlesDue === 0 && f.repertoireDue === 0 && (
                      <div className="h-[3px] w-full rounded bg-[#2a2723]" />
                    )}
                  </div>
                  <span className="text-[9px] text-[var(--text-muted)] truncate max-w-full">
                    {f.dayOffset === 0 ? "Now" : f.dayOffset % 2 === 0 ? f.label : ""}
                  </span>
                </div>
              );
            })}
          </div>
          <div className="flex items-center gap-4 text-[11px] text-[var(--text-muted)]">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-[var(--green)]" /> Puzzles
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-[var(--accent)]" /> Repertoire
            </span>
          </div>
        </div>
      </div>

      {/* Phase + Motifs + Time Trouble */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 flex flex-col gap-3">
          <div className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
            Errors by Game Phase
          </div>
          <div className="flex flex-col gap-2">
            {data.phases.map((p) => (
              <div
                key={p.phase}
                className="rounded-lg border border-[var(--border-subtle)] bg-[#141310] p-3 flex items-center justify-between gap-2"
              >
                <div>
                  <div className="flex items-center gap-2 text-xs font-bold">
                    <span className="capitalize text-[var(--text-primary)]">{p.phase}</span>
                    <span className="text-[var(--accent)]">{p.puzzles} blunders</span>
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                    Avg drop {(p.avgDrop / 100).toFixed(2)}p · {Math.round(p.accuracy * 100)}% clean
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {p.phase === "opening" && (
                    <button
                      type="button"
                      onClick={() => onOpenOpeningMistakes({ opening: "all" })}
                      className="rounded border border-[var(--border)] px-2 py-1 text-[10px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      Inspect
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onDrillPuzzles({ phase: p.phase, mode: "mixed" })}
                    className="rounded bg-[var(--bg-elevated)] border border-[var(--border)] px-2.5 py-1 text-[10px] font-bold text-[var(--text-primary)] hover:border-[var(--accent)]"
                  >
                    Drill →
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 flex flex-col gap-3">
          <div className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
            Tactical Motifs
          </div>
          {data.motifs.length === 0 ? (
            <div className="text-xs text-[var(--text-muted)]">No motif tags yet.</div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {data.motifs.slice(0, 6).map((m) => {
                const meta = MOTIF_META[m.motif] ?? { label: m.motif, color: "var(--accent)" };
                return (
                  <button
                    key={m.motif}
                    type="button"
                    onClick={() => onDrillPuzzles({ motif: m.motif, mode: "mixed" })}
                    className="flex items-center justify-between rounded-lg border border-transparent px-2 py-1 text-xs hover:border-[var(--border)] hover:bg-[#141310] transition text-left"
                  >
                    <span className="font-semibold" style={{ color: meta.color }}>
                      {meta.label}
                    </span>
                    <div className="flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
                      <span>{m.count}</span>
                      <span className="rounded bg-[#141310] px-1.5 py-0.5 font-mono">
                        {Math.round(m.accuracy * 100)}%
                      </span>
                      <span className="text-[10px] font-semibold text-[var(--accent)]">Drill →</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 flex flex-col gap-3">
          <div className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
            Time Trouble Impact
          </div>
          {totalClockBlunders === 0 ? (
            <div className="text-xs text-[var(--text-muted)]">
              Not enough clock-annotated games yet to measure time-trouble blunders.
            </div>
          ) : (
            <>
              <div className="text-2xl font-extrabold text-[var(--text-primary)]">
                {lowClockPct}%
              </div>
              <p className="text-xs text-[var(--text-secondary)]">
                of your recent blunders happened with <b>&le; 60 seconds</b> left on the clock (
                {data.timeTrouble.lowClockBlunders} of {totalClockBlunders}).
              </p>
              <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#24221e]">
                <div style={{ width: `${lowClockPct}%` }} className="h-full bg-[var(--orange)]" />
              </div>
            </>
          )}
        </div>
      </div>

      {/* Opening Performance Table */}
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
          <span className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
            Opening Breakdown (Top 15)
          </span>
          <div className="flex items-center gap-3">
            <span className="text-[10px] text-[var(--text-muted)] sm:hidden">Swipe table →</span>
            <button
              type="button"
              onClick={() => onOpenOpeningMistakes({ opening: "all" })}
              className="text-xs font-semibold text-[var(--accent)] hover:underline"
            >
              All Opening Mistakes →
            </button>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border-subtle)] bg-[#141310] text-[10px] uppercase text-[var(--text-muted)]">
              <tr>
                <th className="px-4 py-2.5">Opening</th>
                <th className="px-3 py-2.5">Games</th>
                <th className="px-3 py-2.5">Winrate (W/D/L)</th>
                <th className="px-3 py-2.5">Avg Accuracy</th>
                <th className="px-3 py-2.5">Blunders</th>
                <th className="px-4 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {data.openings.map((o) => {
                const wr = Math.round((o.wins / Math.max(1, o.games)) * 100);
                return (
                  <tr key={`${o.eco}-${o.name}`} className="hover:bg-[var(--bg-hover)]/40">
                    <td className="px-4 py-2.5">
                      <button
                        type="button"
                        onClick={() => onBrowseGames({ opening: o.name })}
                        className="text-left hover:underline"
                      >
                        <span className="mr-2 rounded bg-[var(--accent-dim)] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[var(--accent)]">
                          {o.eco}
                        </span>
                        <span className="font-semibold text-[var(--text-primary)]">{o.name}</span>
                      </button>
                    </td>
                    <td className="px-3 py-2.5 tabular-nums font-semibold">{o.games}</td>
                    <td className="px-3 py-2.5 tabular-nums">
                      <span
                        className={`font-bold ${
                          wr >= 52 ? "text-[var(--green)]" : wr <= 44 ? "text-[var(--red)]" : "text-[var(--accent)]"
                        }`}
                      >
                        {wr}%
                      </span>{" "}
                      <span className="text-[var(--text-muted)]">
                        ({o.wins}/{o.draws}/{o.losses})
                      </span>
                    </td>
                    <td className="px-3 py-2.5 tabular-nums">
                      {o.avgAccuracy !== null ? `${o.avgAccuracy}%` : "—"}
                    </td>
                    <td className="px-3 py-2.5 tabular-nums text-[var(--orange)]">
                      {o.puzzlesCount}
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onOpenOpeningMistakes({ opening: o.name })}
                          className="rounded border border-[var(--border)] bg-[#141310] px-2 py-0.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        >
                          Errors
                        </button>
                        {o.puzzlesCount > 0 && (
                          <button
                            type="button"
                            onClick={() => onDrillPuzzles({ opening: o.name, mode: "mixed" })}
                            className="rounded border border-[var(--green)]/35 bg-[var(--green-dim)] px-2 py-0.5 text-[11px] font-bold text-[var(--green)] hover:bg-[var(--green)]/25"
                          >
                            Drill
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
