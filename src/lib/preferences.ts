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
  boardTheme: BoardThemeKey;
  showCoordinates: boolean;
  dailyGoal: number;
}

const PREFS_KEY = "chessRecall:preferences:v1";

const DEFAULT_PREFS: UserPreferences = {
  soundEnabled: true,
  boardTheme: "walnut",
  showCoordinates: true,
  dailyGoal: 20,
};

let audioCtx: AudioContext | null = null;
let cachedSnapshot: UserPreferences | null = null;
let cachedRawJson: string | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!audioCtx) {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (Ctx) audioCtx = new Ctx();
  }
  if (audioCtx && audioCtx.state === "suspended") {
    void audioCtx.resume().catch(() => undefined);
  }
  return audioCtx;
}

export type ChessSoundType =
  | "move"
  | "capture"
  | "check"
  | "castle"
  | "correct"
  | "wrong"
  | "complete";

export function playChessSound(type: ChessSoundType, enabled = true): void {
  if (!enabled) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);

    switch (type) {
      case "move": {
        osc.type = "triangle";
        osc.frequency.setValueAtTime(220, now);
        osc.frequency.exponentialRampToValueAtTime(110, now + 0.055);
        gain.gain.setValueAtTime(0.16, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
        osc.start(now);
        osc.stop(now + 0.065);
        break;
      }
      case "capture": {
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(310, now);
        osc.frequency.exponentialRampToValueAtTime(95, now + 0.075);
        gain.gain.setValueAtTime(0.18, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
        osc.start(now);
        osc.stop(now + 0.085);
        break;
      }
      case "castle": {
        osc.type = "triangle";
        osc.frequency.setValueAtTime(260, now);
        osc.frequency.setValueAtTime(340, now + 0.05);
        gain.gain.setValueAtTime(0.14, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
        osc.start(now);
        osc.stop(now + 0.12);
        break;
      }
      case "check": {
        osc.type = "sine";
        osc.frequency.setValueAtTime(520, now);
        osc.frequency.exponentialRampToValueAtTime(380, now + 0.12);
        gain.gain.setValueAtTime(0.16, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
        osc.start(now);
        osc.stop(now + 0.135);
        break;
      }
      case "correct": {
        osc.type = "sine";
        osc.frequency.setValueAtTime(523.25, now);
        osc.frequency.setValueAtTime(659.25, now + 0.065);
        gain.gain.setValueAtTime(0.13, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
        osc.start(now);
        osc.stop(now + 0.19);
        break;
      }
      case "wrong": {
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(175, now);
        osc.frequency.exponentialRampToValueAtTime(120, now + 0.14);
        gain.gain.setValueAtTime(0.12, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
        osc.start(now);
        osc.stop(now + 0.16);
        break;
      }
      case "complete": {
        osc.type = "sine";
        osc.frequency.setValueAtTime(523.25, now);
        osc.frequency.setValueAtTime(659.25, now + 0.08);
        osc.frequency.setValueAtTime(783.99, now + 0.16);
        gain.gain.setValueAtTime(0.14, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
        osc.start(now);
        osc.stop(now + 0.34);
        break;
      }
    }
  } catch {
    // ignore audio errors
  }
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
