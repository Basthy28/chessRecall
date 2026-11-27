"use client";

import { useEffect, useRef } from "react";
import { Chess } from "chess.js";
import { Chessground } from "chessground";
import type { Api } from "chessground/api";
import type { Config } from "chessground/config";
import type { Color, Key } from "chessground/types";
import type { DrawShape } from "chessground/draw";
import { BOARD_THEMES, type BoardThemeKey } from "@/lib/preferences";

export interface MoveAnnotationOverlay {
  square: Key;
  symbol: string;
  color: string;
}

interface ChessBoardProps {
  fen?: string;
  orientation?: Color;
  lastMove?: [Key, Key];
  onMove?: (orig: Key, dest: Key) => void;
  interactive?: boolean;
  allowAnyColorMoves?: boolean;
  className?: string;
  showCoordinates?: boolean;
  annotation?: MoveAnnotationOverlay;
  shapes?: DrawShape[];
  theme?: BoardThemeKey;
  highlightSquare?: Key | null;
}

function getLegalDests(fen: string): Map<Key, Key[]> {
  const chess = new Chess(fen);
  const dests = new Map<Key, Key[]>();
  for (const move of chess.moves({ verbose: true })) {
    const froms = dests.get(move.from as Key) ?? [];
    froms.push(move.to as Key);
    dests.set(move.from as Key, froms);
  }
  return dests;
}

function swapFenTurn(fen: string): string {
  const parts = fen.split(" ");
  if (parts.length < 2) return fen;
  parts[1] = parts[1] === "w" ? "b" : "w";
  return parts.join(" ");
}

function getAllSideDests(fen: string): Map<Key, Key[]> {
  const merged = new Map<Key, Key[]>();
  const addFrom = (source: Map<Key, Key[]>) => {
    for (const [from, toSquares] of source.entries()) {
      const current = merged.get(from) ?? [];
      for (const to of toSquares) {
        if (!current.includes(to)) current.push(to);
      }
      merged.set(from, current);
    }
  };
  addFrom(getLegalDests(fen));
  addFrom(getLegalDests(swapFenTurn(fen)));
  return merged;
}

function getTurnColor(fen: string): Color {
  return new Chess(fen).turn() === "w" ? "white" : "black";
}

function getCheckColor(fen: string): Color | false {
  const chess = new Chess(fen);
  if (!chess.inCheck()) return false;
  return chess.turn() === "w" ? "white" : "black";
}

function squareToPercent(square: Key, orientation: Color): { left: string; top: string } {
  const file = square.charCodeAt(0) - 97;
  const rank = parseInt(square[1], 10) - 1;
  const col = orientation === "white" ? file : 7 - file;
  const row = orientation === "white" ? 7 - rank : rank;
  return {
    left: `${col * 12.5 + 9}%`,
    top: `${row * 12.5 + 0.5}%`,
  };
}

export default function ChessBoard({
  fen,
  orientation = "white",
  lastMove,
  onMove,
  interactive = true,
  allowAnyColorMoves = false,
  className = "",
  showCoordinates = true,
  annotation,
  shapes,
  theme = "walnut",
  highlightSquare = null,
}: ChessBoardProps) {
  const innerRef = useRef<HTMLDivElement>(null);
  const apiRef = useRef<Api | null>(null);
  const onMoveRef = useRef(onMove);
  const themeDef = BOARD_THEMES[theme] ?? BOARD_THEMES.walnut;

  useEffect(() => {
    onMoveRef.current = onMove;
  }, [onMove]);

  useEffect(() => {
    const el = innerRef.current;
    if (!el) return;

    const currentFen = fen ?? "start";
    const turnColor = getTurnColor(currentFen);
    const checkColor = getCheckColor(currentFen);
    const dests = interactive
      ? allowAnyColorMoves
        ? getAllSideDests(currentFen)
        : getLegalDests(currentFen)
      : new Map();

    const config: Config = {
      fen: currentFen,
      orientation,
      turnColor,
      check: checkColor,
      coordinates: false,
      movable: {
        free: false,
        color: interactive ? (allowAnyColorMoves ? "both" : turnColor) : undefined,
        dests,
        showDests: true,
      },
      animation: { enabled: true, duration: 140 },
      highlight: {
        lastMove: true,
        check: true,
        custom: highlightSquare ? new Map([[highlightSquare, "hint-square"]]) : undefined,
      },
      premovable: { enabled: false },
      draggable: { enabled: interactive },
      selectable: { enabled: interactive },
      drawable: {
        enabled: true,
        eraseOnClick: false,
        autoShapes: shapes ?? [],
      },
      events: {
        move: (orig, dest) => onMoveRef.current?.(orig, dest),
      },
    };

    apiRef.current = Chessground(el, config);

    const rafId = requestAnimationFrame(() => {
      apiRef.current?.redrawAll();
    });
    const resizeObserver = new ResizeObserver(() => {
      apiRef.current?.redrawAll();
    });
    resizeObserver.observe(el);

    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      apiRef.current?.destroy();
      apiRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!apiRef.current) return;
    const currentFen = fen ?? "start";
    const turnColor = getTurnColor(currentFen);
    const checkColor = getCheckColor(currentFen);
    const dests = interactive
      ? allowAnyColorMoves
        ? getAllSideDests(currentFen)
        : getLegalDests(currentFen)
      : new Map();

    apiRef.current.set({
      fen: currentFen,
      orientation,
      turnColor,
      check: checkColor,
      lastMove: lastMove ?? undefined,
      highlight: {
        lastMove: true,
        check: true,
        custom: highlightSquare ? new Map([[highlightSquare, "hint-square"]]) : new Map(),
      },
      movable: {
        free: false,
        color: interactive ? (allowAnyColorMoves ? "both" : turnColor) : undefined,
        dests,
        showDests: true,
      },
    });
  }, [fen, orientation, lastMove, interactive, allowAnyColorMoves, highlightSquare]);

  useEffect(() => {
    if (!apiRef.current) return;
    apiRef.current.set({
      drawable: { autoShapes: shapes ?? [] },
    });
  }, [shapes]);

  return (
    <div
      className={`chess-recall-board relative ${className}`}
      style={
        {
          paddingBottom: "100%",
          overflow: "visible",
          borderRadius: "8px",
          "--board-light": themeDef.light,
          "--board-dark": themeDef.dark,
        } as React.CSSProperties
      }
    >
      {showCoordinates && (
        <div style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 3 }}>
          {(() => {
            const files = ["a", "b", "c", "d", "e", "f", "g", "h"];
            const ranks = ["1", "2", "3", "4", "5", "6", "7", "8"];
            const fileOrder = orientation === "white" ? files : [...files].reverse();
            const rankOrderTopToBottom = orientation === "white" ? [...ranks].reverse() : ranks;

            const isDarkSquare = (file: string, rank: string) => {
              const f = files.indexOf(file);
              const r = ranks.indexOf(rank);
              return f >= 0 && r >= 0 && (f + r) % 2 === 0;
            };

            const labelColor = (file: string, rank: string) =>
              isDarkSquare(file, rank) ? themeDef.coordOnDark : themeDef.coordOnLight;

            return (
              <>
                {fileOrder.map((file, idx) => {
                  const rank = orientation === "white" ? "1" : "8";
                  return (
                    <span
                      key={`file-${file}`}
                      style={{
                        position: "absolute",
                        bottom: "2px",
                        left: `calc(${idx * 12.5}% + 4px)`,
                        fontSize: "10px",
                        fontWeight: 800,
                        color: labelColor(file, rank),
                        userSelect: "none",
                        lineHeight: 1,
                      }}
                    >
                      {file}
                    </span>
                  );
                })}
                {rankOrderTopToBottom.map((rank, idx) => {
                  const displayFile = orientation === "white" ? "h" : "a";
                  return (
                    <span
                      key={`rank-${rank}`}
                      style={{
                        position: "absolute",
                        top: `calc(${idx * 12.5}% + 3px)`,
                        right: "4px",
                        fontSize: "10px",
                        fontWeight: 800,
                        color: labelColor(displayFile, rank),
                        userSelect: "none",
                        lineHeight: 1,
                      }}
                    >
                      {rank}
                    </span>
                  );
                })}
              </>
            );
          })()}
        </div>
      )}
      <div
        ref={innerRef}
        style={{ position: "absolute", top: 0, left: 0, width: "100%", height: "100%", borderRadius: "8px", overflow: "hidden" }}
      />
      {annotation && (() => {
        const pos = squareToPercent(annotation.square, orientation);
        return (
          <div
            style={{
              position: "absolute",
              left: pos.left,
              top: pos.top,
              pointerEvents: "none",
              zIndex: 5,
              background: annotation.color,
              color: "#fff",
              borderRadius: "50%",
              width: "22%",
              maxWidth: "28px",
              aspectRatio: "1",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: "clamp(8px, 1.8vw, 13px)",
              fontWeight: 900,
              boxShadow: "0 2px 6px rgba(0,0,0,0.65)",
              lineHeight: 1,
              transform: "translate(-2px, -2px)",
            }}
          >
            {annotation.symbol}
          </div>
        );
      })()}
    </div>
  );
}
