import { Chess } from "chess.js";

export interface ParsedPgnNode {
  uci: string;
  san: string;
  fen: string;
  parentFen: string;
  ply: number;
  comment: string;
  nag: string | null;
  children: ParsedPgnNode[];
}

export interface ParsedPgnGame {
  headers: Record<string, string>;
  root: ParsedPgnNode;
}

type Token =
  | { type: "comment"; value: string }
  | { type: "nag"; value: string }
  | { type: "lparen" }
  | { type: "rparen" }
  | { type: "word"; value: string };

function tokenizeMovetext(movetext: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = movetext.length;

  while (i < n) {
    const ch = movetext[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    if (ch === "{") {
      const end = movetext.indexOf("}", i + 1);
      if (end === -1) {
        tokens.push({ type: "comment", value: movetext.slice(i + 1).trim() });
        break;
      }
      tokens.push({ type: "comment", value: movetext.slice(i + 1, end).trim() });
      i = end + 1;
      continue;
    }

    if (ch === ";") {
      const end = movetext.indexOf("\n", i + 1);
      i = end === -1 ? n : end + 1;
      continue;
    }

    if (ch === "(") {
      tokens.push({ type: "lparen" });
      i++;
      continue;
    }

    if (ch === ")") {
      tokens.push({ type: "rparen" });
      i++;
      continue;
    }

    if (ch === "$") {
      let j = i + 1;
      while (j < n && /\d/.test(movetext[j])) j++;
      tokens.push({ type: "nag", value: movetext.slice(i, j) });
      i = j;
      continue;
    }

    let j = i;
    while (j < n && !/[\s{}();$]/.test(movetext[j])) j++;
    const word = movetext.slice(i, j);
    if (word) tokens.push({ type: "word", value: word });
    i = j;
  }

  return tokens;
}

const NAG_SYMBOL: Record<string, string> = {
  "$1": "!",
  "$2": "?",
  "$3": "!!",
  "$4": "??",
  "$5": "!?",
  "$6": "?!",
};

function splitPgnGames(pgnText: string): string[] {
  const normalized = pgnText.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  const lines = normalized.split("\n");
  const chunks: string[] = [];
  let current: string[] = [];
  let sawMovetext = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[") && sawMovetext) {
      chunks.push(current.join("\n"));
      current = [line];
      sawMovetext = false;
      continue;
    }
    if (trimmed && !trimmed.startsWith("[")) {
      sawMovetext = true;
    }
    current.push(line);
  }
  if (current.length > 0) chunks.push(current.join("\n"));
  return chunks.filter((c) => c.trim().length > 0);
}

export const MAX_PGN_CHARS = 512_000;
export const MAX_PGN_GAMES = 64;
const MAX_NODES_PER_GAME = 2500;

export function parsePgnTree(pgnText: string): ParsedPgnGame[] {
  if (pgnText.length > MAX_PGN_CHARS) {
    throw new Error(`PGN payload exceeds ${MAX_PGN_CHARS} characters`);
  }
  const gameChunks = splitPgnGames(pgnText).slice(0, MAX_PGN_GAMES);
  const results: ParsedPgnGame[] = [];

  for (const chunk of gameChunks) {
    const headers: Record<string, string> = {};
    const moveLines: string[] = [];
    for (const line of chunk.split("\n")) {
      const m = line.trim().match(/^\[([A-Za-z0-9_]+)\s+"(.*)"\]$/);
      if (m) {
        headers[m[1]] = m[2];
      } else {
        moveLines.push(line);
      }
    }

    let startFen = new Chess().fen();
    if (headers.FEN && headers.FEN.trim()) {
      try {
        startFen = new Chess(headers.FEN.trim()).fen();
      } catch {
        throw new Error(`Invalid FEN header in PGN: ${headers.FEN.trim()}`);
      }
    }
    const root: ParsedPgnNode = {
      uci: "",
      san: "",
      fen: startFen,
      parentFen: startFen,
      ply: 0,
      comment: "",
      nag: null,
      children: [],
    };

    const tokens = tokenizeMovetext(moveLines.join(" "));
    let idx = 0;
    let parsedNodes = 0;

    function parseSequence(parentNode: ParsedPgnNode): void {
      let current = parentNode;
      let prevParent = parentNode;

      while (idx < tokens.length && parsedNodes < MAX_NODES_PER_GAME) {
        const tok = tokens[idx];

        if (tok.type === "rparen") {
          idx++;
          return;
        }

        if (tok.type === "lparen") {
          idx++;
          parseSequence(prevParent);
          continue;
        }

        if (tok.type === "comment") {
          idx++;
          if (tok.value && !tok.value.startsWith("[%")) {
            current.comment = current.comment ? `${current.comment}\n${tok.value}` : tok.value;
          }
          continue;
        }

        if (tok.type === "nag") {
          idx++;
          current.nag = NAG_SYMBOL[tok.value] ?? current.nag;
          continue;
        }

        // word token
        idx++;
        const rawWord = tok.value;
        if (
          rawWord === "1-0" ||
          rawWord === "0-1" ||
          rawWord === "1/2-1/2" ||
          rawWord === "*" ||
          /^\d+\.+$/.test(rawWord)
        ) {
          continue;
        }

        // Strip leading move numbers like "1.e4" or "12...Nf6"
        const cleanSan = rawWord.replace(/^\d+\.+/, "").trim();
        if (!cleanSan) continue;

        let inlineNag: string | null = null;
        let sanBody = cleanSan;
        const nagMatch = cleanSan.match(/(!!|\?\?|!\?|\?!|!|\?)$/);
        if (nagMatch) {
          inlineNag = nagMatch[1];
          sanBody = cleanSan.slice(0, -inlineNag.length);
        }

        const board = new Chess(current.fen);
        let moveObj;
        try {
          moveObj = board.move(sanBody);
        } catch {
          moveObj = null;
        }
        if (!moveObj) continue;

        const uci = `${moveObj.from}${moveObj.to}${moveObj.promotion ?? ""}`;
        const nextFen = board.fen();
        let child = current.children.find((c) => c.uci === uci);
        if (!child) {
          parsedNodes++;
          child = {
            uci,
            san: moveObj.san,
            fen: nextFen,
            parentFen: current.fen,
            ply: current.ply + 1,
            comment: "",
            nag: inlineNag,
            children: [],
          };
          current.children.push(child);
        } else if (inlineNag && !child.nag) {
          child.nag = inlineNag;
        }

        prevParent = current;
        current = child;
      }
    }

    parseSequence(root);
    if (root.children.length > 0) {
      results.push({ headers, root });
    }
  }

  return results;
}

export function flattenPgnTree(
  root: ParsedPgnNode,
  userColor: "white" | "black"
): Array<{
  fen: string;
  parentFen: string;
  moveUci: string;
  moveSan: string;
  ply: number;
  isUserMove: boolean;
  comment: string;
  nag: string | null;
}> {
  const out: Array<{
    fen: string;
    parentFen: string;
    moveUci: string;
    moveSan: string;
    ply: number;
    isUserMove: boolean;
    comment: string;
    nag: string | null;
  }> = [];

  function walk(node: ParsedPgnNode) {
    for (const child of node.children) {
      const turnColor = child.parentFen.split(" ")[1] === "b" ? "black" : "white";
      out.push({
        fen: child.fen,
        parentFen: child.parentFen,
        moveUci: child.uci,
        moveSan: child.san,
        ply: child.ply,
        isUserMove: turnColor === userColor,
        comment: child.comment,
        nag: child.nag,
      });
      walk(child);
    }
  }

  walk(root);
  return out;
}
