"use client";

import { useEffect, useState } from "react";
import { BookOpen, Globe, UserCheck } from "lucide-react";
import { getClientAuthHeaders } from "@/lib/supabase";
import { getAllViewerUsernames, readLinkedAccounts } from "@/lib/linkedAccounts";
import type { ExplorerResponse } from "@/types";

interface OpeningExplorerProps {
  fen: string;
  onPlayMove?: (uci: string) => void;
}

const RATING_PRESETS = [
  { label: "All", value: "1000,1200,1400,1600,1800,2000,2200" },
  { label: "1000-1600", value: "1000,1200,1400" },
  { label: "1600-2000", value: "1600,1800" },
  { label: "2000+", value: "2000,2200,2500" },
];

export default function OpeningExplorer({ fen, onPlayMove }: OpeningExplorerProps) {
  const [source, setSource] = useState<"lichess" | "masters" | "mine">("lichess");
  const [ratings, setRatings] = useState(RATING_PRESETS[0].value);
  const [data, setData] = useState<ExplorerResponse | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const viewers = getAllViewerUsernames(readLinkedAccounts()).join(",");
        const db = source === "masters" ? "masters" : "lichess";
        const params = new URLSearchParams({ fen, db, ratings, viewers });
        const res = await fetch(`/api/explorer?${params.toString()}`, {
          headers: await getClientAuthHeaders(),
        });
        if (!res.ok) return;
        const json = (await res.json()) as ExplorerResponse;
        if (!cancelled) setData(json);
      } catch {
        // ignore network hiccup
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [fen, source, ratings]);

  const lichessTotal = data ? data.lichess.white + data.lichess.draws + data.lichess.black : 0;
  const userTotal = data?.userGames.total ?? 0;

  return (
    <div className="flex flex-col gap-2.5 p-3 text-xs">
      {/* Header + opening badge */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
          <BookOpen className="h-3.5 w-3.5 text-[var(--accent)]" />
          Opening Explorer
        </div>
        {data?.opening && (
          <span
            title={`${data.opening.eco} · ${data.opening.name}`}
            className="max-w-[200px] truncate rounded-full border border-[var(--accent)]/30 bg-[var(--accent-dim)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent)]"
          >
            {data.opening.eco} · {data.opening.name}
          </span>
        )}
      </div>

      {/* Source switch */}
      <div className="grid grid-cols-3 gap-1 rounded-lg bg-[#141310] p-1 border border-[var(--border-subtle)]">
        <button
          type="button"
          onClick={() => setSource("lichess")}
          className={`flex items-center justify-center gap-1 rounded-md py-1.5 text-[11px] font-semibold transition ${
            source === "lichess"
              ? "bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-sm"
              : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
          }`}
        >
          <Globe className="h-3 w-3" /> Lichess
        </button>
        <button
          type="button"
          onClick={() => setSource("masters")}
          className={`flex items-center justify-center gap-1 rounded-md py-1.5 text-[11px] font-semibold transition ${
            source === "masters"
              ? "bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-sm"
              : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
          }`}
        >
          Masters
        </button>
        <button
          type="button"
          onClick={() => setSource("mine")}
          className={`flex items-center justify-center gap-1 rounded-md py-1.5 text-[11px] font-semibold transition ${
            source === "mine"
              ? "bg-[var(--bg-elevated)] text-[var(--green)] shadow-sm"
              : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
          }`}
        >
          <UserCheck className="h-3 w-3" /> Yours ({userTotal})
        </button>
      </div>

      {source === "lichess" && (
        <div className="flex flex-wrap gap-1">
          {RATING_PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              onClick={() => setRatings(p.value)}
              className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold transition ${
                ratings === p.value
                  ? "border-[var(--accent)]/40 bg-[var(--accent-dim)] text-[var(--accent)]"
                  : "border-[var(--border-subtle)] bg-transparent text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
      )}

      {/* Move rows */}
      <div className="flex flex-col divide-y divide-[var(--border-subtle)] rounded-lg border border-[var(--border-subtle)] bg-[#161512] overflow-hidden">
        {loading && !data ? (
          <div className="p-4 text-center text-[var(--text-muted)]">Loading explorer…</div>
        ) : source === "mine" ? (
          userTotal === 0 || !data?.userGames.moves.length ? (
            <div className="p-4 text-center text-[var(--text-muted)]">
              No games in your history reached this position.
            </div>
          ) : (
            data.userGames.moves.map((m) => {
              const wPct = Math.round((m.wins / m.games) * 100);
              const dPct = Math.round((m.draws / m.games) * 100);
              const lPct = Math.max(0, 100 - wPct - dPct);
              return (
                <button
                  key={m.uci}
                  type="button"
                  onClick={() => onPlayMove?.(m.uci)}
                  className="flex items-center gap-2.5 px-2.5 py-2 text-left transition hover:bg-[var(--bg-hover)]"
                >
                  <span className="w-12 font-mono text-[12px] font-bold text-[var(--text-primary)]">
                    {m.san}
                  </span>
                  <span className="w-12 text-[11px] tabular-nums text-[var(--text-muted)]">
                    {m.games}x
                  </span>
                  <div className="flex h-3.5 flex-1 overflow-hidden rounded-sm bg-[#252320] text-[9px] font-bold">
                    {wPct > 0 && (
                      <div
                        style={{ width: `${wPct}%` }}
                        className="flex items-center justify-center bg-[var(--green)] text-[#111]"
                      >
                        {wPct >= 18 ? `${wPct}%` : ""}
                      </div>
                    )}
                    {dPct > 0 && (
                      <div
                        style={{ width: `${dPct}%` }}
                        className="flex items-center justify-center bg-[#68645d] text-white"
                      >
                        {dPct >= 18 ? `${dPct}%` : ""}
                      </div>
                    )}
                    {lPct > 0 && (
                      <div
                        style={{ width: `${lPct}%` }}
                        className="flex items-center justify-center bg-[var(--red)] text-white"
                      >
                        {lPct >= 18 ? `${lPct}%` : ""}
                      </div>
                    )}
                  </div>
                </button>
              );
            })
          )
        ) : !data || lichessTotal === 0 || data.lichess.moves.length === 0 ? (
          <div className="p-4 text-center text-[var(--text-muted)]">
            No {source === "masters" ? "master" : "Lichess"} games in book here.
          </div>
        ) : (
          data.lichess.moves.map((m) => {
            const tot = Math.max(1, m.total);
            const wPct = Math.round((m.white / tot) * 100);
            const dPct = Math.round((m.draws / tot) * 100);
            const bPct = Math.max(0, 100 - wPct - dPct);
            const sharePct = Math.round((m.total / Math.max(1, lichessTotal)) * 100);
            return (
              <button
                key={m.uci}
                type="button"
                onClick={() => onPlayMove?.(m.uci)}
                className="flex items-center gap-2 px-2.5 py-2 text-left transition hover:bg-[var(--bg-hover)]"
              >
                <span className="w-11 font-mono text-[12px] font-bold text-[var(--text-primary)]">
                  {m.san}
                </span>
                <span className="w-14 text-[10px] tabular-nums text-[var(--text-muted)]">
                  {sharePct}% · {m.total >= 1000 ? `${(m.total / 1000).toFixed(1)}k` : m.total}
                </span>
                <div className="flex h-3.5 flex-1 overflow-hidden rounded-sm border border-white/10 text-[9px] font-bold">
                  {wPct > 0 && (
                    <div
                      style={{ width: `${wPct}%` }}
                      className="flex items-center justify-center bg-[#eae6df] text-[#141310]"
                    >
                      {wPct >= 20 ? `${wPct}%` : ""}
                    </div>
                  )}
                  {dPct > 0 && (
                    <div
                      style={{ width: `${dPct}%` }}
                      className="flex items-center justify-center bg-[#68645d] text-white"
                    >
                      {dPct >= 20 ? `${dPct}%` : ""}
                    </div>
                  )}
                  {bPct > 0 && (
                    <div
                      style={{ width: `${bPct}%` }}
                      className="flex items-center justify-center bg-[#23211e] text-[#eae6df]"
                    >
                      {bPct >= 20 ? `${bPct}%` : ""}
                    </div>
                  )}
                </div>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
