"use client";

import { useCallback, useSyncExternalStore } from "react";

export type BoardThemeKey = "amber" | "walnut" | "emerald" | "slate";

export interface BoardThemeDef {
  key: BoardThemeKey;
  label: string;
  light: string;
  dark: string;
  coordOnLight: string;
  coordOnDark: string;
}

export const BOARD_THEMES: Record<BoardThemeKey, BoardThemeDef> = {
  amber: {
    key: "amber",
    label: "Classic Amber",
    light: "#f2d4a8",
    dark: "#ad7a4f",
    coordOnLight: "rgba(92, 56, 26, 0.85)",
    coordOnDark: "rgba(245, 224, 192, 0.9)",
  },
  walnut: {
    key: "walnut",
    label: "Warm Walnut",
    light: "#ead9c0",
    dark: "#8b6343",
    coordOnLight: "rgba(75, 48, 28, 0.85)",
    coordOnDark: "rgba(240, 226, 204, 0.9)",
  },
  emerald: {
    key: "emerald",
    label: "Tournament Green",
    light: "#eeeed2",
    dark: "#769656",
    coordOnLight: "rgba(72, 98, 46, 0.9)",
    coordOnDark: "rgba(238, 238, 210, 0.92)",
  },
  slate: {
    key: "slate",
    label: "Midnight Slate",
    light: "#dee3e6",
    dark: "#6d8194",
    coordOnLight: "rgba(44, 62, 80, 0.85)",
    coordOnDark: "rgba(236, 242, 247, 0.92)",
  },
};

export interface UserPreferences {
  soundEnabled: boolean;
  soundVolume: number; // 0..100
  boardTheme: BoardThemeKey;
  showCoordinates: boolean;
  dailyGoal: number;
}

const PREFS_KEY = "chessRecall:preferences:v1";

const DEFAULT_PREFS: UserPreferences = {
  soundEnabled: true,
  soundVolume: 70,
  boardTheme: "walnut",
  showCoordinates: true,
  dailyGoal: 20,
};

let cachedSnapshot: UserPreferences | null = null;
let cachedRawJson: string | null = null;

export type ChessSoundType =
  | "move"
  | "capture"
  | "check"
  | "castle"
  | "correct"
  | "wrong"
  | "complete"
  | "low-time";

const SOUND_FILE_MAP: Record<Exclude<ChessSoundType, "castle">, string> = {
  move: "/sounds/Move.mp3",
  capture: "/sounds/Capture.mp3",
  check: "/sounds/Check.mp3",
  correct: "/sounds/Confirmation.mp3",
  wrong: "/sounds/Error.mp3",
  complete: "/sounds/GenericNotify.mp3",
  "low-time": "/sounds/LowTime.mp3",
};

const audioElementCache = new Map<string, HTMLAudioElement>();
const lastPlayedAt = new Map<ChessSoundType, number>();
const DEBOUNCE_MS = 55;

function getOrPreloadAudio(src: string): HTMLAudioElement | null {
  if (typeof window === "undefined" || typeof Audio === "undefined") return null;
  let base = audioElementCache.get(src);
  if (!base) {
    base = new Audio(src);
    base.preload = "auto";
    audioElementCache.set(src, base);
  }
  return base;
}

function playSample(src: string, volume01: number): void {
  const base = getOrPreloadAudio(src);
  if (!base) return;
  try {
    const instance = base.cloneNode(true) as HTMLAudioElement;
    instance.volume = Math.max(0, Math.min(1, volume01));
    const p = instance.play();
    if (p && typeof p.catch === "function") {
      p.catch(() => undefined);
    }
  } catch {
    // ignore autoplay / audio errors
  }
}

export function soundForMove(
  move: {
    captured?: unknown;
    san?: string;
    flags?: string;
    isKingsideCastle?: () => boolean;
    isQueensideCastle?: () => boolean;
  },
  inCheck: boolean
): ChessSoundType {
  if (inCheck) return "check";
  if (
    move.isKingsideCastle?.() ||
    move.isQueensideCastle?.() ||
    move.san === "O-O" ||
    move.san === "O-O-O" ||
    (move.flags && (move.flags.includes("k") || move.flags.includes("q")))
  ) {
    return "castle";
  }
  if (move.captured) return "capture";
  return "move";
}

export function playChessSound(
  type: ChessSoundType,
  enabled = true,
  volumePercent?: number
): void {
  if (!enabled || typeof window === "undefined") return;
  if (typeof document !== "undefined" && document.hidden) return;

  const now = performance.now();
  const prevAt = lastPlayedAt.get(type) ?? 0;
  if (now - prevAt < DEBOUNCE_MS) return;
  lastPlayedAt.set(type, now);

  const volPct = volumePercent ?? readPreferences().soundVolume;
  const vol = Math.max(0, Math.min(1, volPct / 100));
  if (vol <= 0) return;

  if (type === "castle") {
    playSample(SOUND_FILE_MAP.move, vol);
    window.setTimeout(() => {
      playSample(SOUND_FILE_MAP.move, vol * 0.85);
    }, 85);
    return;
  }

  playSample(SOUND_FILE_MAP[type], vol);
}

export function readPreferences(): UserPreferences {
  if (typeof window === "undefined") return DEFAULT_PREFS;
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFS;
    if (raw === cachedRawJson && cachedSnapshot) return cachedSnapshot;
    const parsed = JSON.parse(raw) as Partial<UserPreferences>;
    const snapshot: UserPreferences = {
      soundEnabled: parsed.soundEnabled ?? DEFAULT_PREFS.soundEnabled,
      soundVolume:
        typeof parsed.soundVolume === "number" &&
        Number.isFinite(parsed.soundVolume) &&
        parsed.soundVolume >= 0 &&
        parsed.soundVolume <= 100
          ? Math.round(parsed.soundVolume)
          : DEFAULT_PREFS.soundVolume,
      boardTheme:
        parsed.boardTheme && parsed.boardTheme in BOARD_THEMES
          ? parsed.boardTheme
          : DEFAULT_PREFS.boardTheme,
      showCoordinates: parsed.showCoordinates ?? DEFAULT_PREFS.showCoordinates,
      dailyGoal:
        typeof parsed.dailyGoal === "number" && parsed.dailyGoal >= 5 && parsed.dailyGoal <= 200
          ? parsed.dailyGoal
          : DEFAULT_PREFS.dailyGoal,
    };
    cachedRawJson = raw;
    cachedSnapshot = snapshot;
    return snapshot;
  } catch {
    return DEFAULT_PREFS;
  }
}

export function savePreferences(next: UserPreferences): void {
  if (typeof window === "undefined") return;
  try {
    const serialized = JSON.stringify(next);
    cachedRawJson = serialized;
    cachedSnapshot = next;
    window.localStorage.setItem(PREFS_KEY, serialized);
    window.dispatchEvent(new Event("chessrecall:prefs"));
  } catch {
    // ignore
  }
}

function subscribePrefs(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  window.addEventListener("chessrecall:prefs", onStoreChange);
  window.addEventListener("storage", onStoreChange);
  return () => {
    window.removeEventListener("chessrecall:prefs", onStoreChange);
    window.removeEventListener("storage", onStoreChange);
  };
}

export function usePreferences(): [UserPreferences, (patch: Partial<UserPreferences>) => void] {
  const prefs = useSyncExternalStore(
    subscribePrefs,
    readPreferences,
    () => DEFAULT_PREFS
  );

  const updatePrefs = useCallback((patch: Partial<UserPreferences>) => {
    const current = readPreferences();
    savePreferences({ ...current, ...patch });
  }, []);

  return [prefs, updatePrefs];
}
