export interface CuratedOpeningDef {
  slug: string;
  name: string;
  eco: string;
  color: "white" | "black";
  level: "Beginner" | "Intermediate" | "Advanced";
  description: string;
  pgn: string;
}

export const CURATED_OPENINGS: CuratedOpeningDef[] = [
  {
    slug: "italian-giuoco-piano",
    name: "Italian Game: Giuoco Piano & Fried Liver",
    eco: "C50",
    color: "white",
    level: "Beginner",
    description: "Classic open 1.e4 repertoire targeting f7 with active central piece play.",
    pgn: `[Event "Italian Game Repertoire"]
1. e4 e5 {Control the center and open lines for bishop and queen.} 2. Nf3 Nc6 3. Bc4 {Aim directly at the vulnerable f7 square.} Bc5 (3... Nf6 {Two Knights Defense} 4. Ng5 {Immediate attack on f7 — the Fried Liver / Knight Attack!} d5 5. exd5 Na5 (5... Nxd5 {Walks into the Fried Liver Sacrifice!} 6. Nxf7 Kxf7 7. Qf3+ Ke6 8. Nc3) 6. Bb5+ c6 7. dxc6 bxc6 8. Be2 h6 9. Nf3 e4 10. Ne5) 4. c3 {Prepare d4 to build a strong pawn center.} Nf6 5. d4 exd4 6. cxd4 Bb4+ 7. Bd2 Bxd2+ 8. Nbxd2 d5 9. exd5 Nxd5 10. Qb3 {Pinning the d5 knight and pressuring b7.} Nce7 11. O-O O-O 12. Rfe1 *`,
  },
  {
    slug: "ruy-lopez-white",
    name: "Ruy Lopez: Morphy Defense",
    eco: "C88",
    color: "white",
    level: "Intermediate",
    description: "Long-term positional pressure against Black's e5 center and queenside.",
    pgn: `[Event "Ruy Lopez Repertoire"]
1. e4 e5 2. Nf3 Nc6 3. Bb5 {The Spanish Torture: pressure the defender of e5.} a6 4. Ba4 Nf6 5. O-O Be7 (5... Nxe4 {Open Variation} 6. d4 b5 7. Bb3 d5 8. dxe5 Be6 9. Nbd2) 6. Re1 {Protect e4 so Bxc6 and Nxe5 becomes a real threat.} b5 7. Bb3 d6 (7... O-O {Marshall Attack preparation} 8. c3 d5 9. exd5 Nxd5 10. Nxe5 Nxe5 11. Rxe5 c6 12. d4) 8. c3 {Prepare d4 and give the bishop a retreat square on c2.} O-O 9. h3 {Prevent Bg4 before playing d4.} Na5 10. Bc2 c5 11. d4 *`,
  },
  {
    slug: "london-system-white",
    name: "London System: Solid Triangle",
    eco: "D02",
    color: "white",
    level: "Beginner",
    description: "Reliable universal setup with Bf4, e3, c3, and strong control over e5.",
    pgn: `[Event "London System Repertoire"]
1. d4 d5 2. Bf4 {Develop the dark-squared bishop outside the pawn chain before playing e3.} Nf6 (2... c5 {Early c5 challenge} 3. e3 Nc6 4. c3 Nf6 5. Nd2 Qb6 6. Qb3 c4 7. Qc2) 3. e3 e6 4. Nf3 c5 5. c3 {Reinforce d4 with a rock-solid pawn pyramid.} Nc6 6. Nbd2 Bd6 7. Bg3 {Keep the diagonal open; if Black captures on g3, hxg3 opens the h-file!} O-O 8. Bd3 b6 9. Ne5 {Plant a strong outpost on e5.} *`,
  },
  {
    slug: "vienna-gambit-white",
    name: "Vienna Gambit & Max Lange",
    eco: "C29",
    color: "white",
    level: "Intermediate",
    description: "Aggressive 1.e4 e5 weapon with Nc3 and an early f4 break.",
    pgn: `[Event "Vienna Gambit Repertoire"]
1. e4 e5 2. Nc3 {Control d5 and prepare an aggressive f4 break.} Nf6 (2... Nc6 3. Bc4 Nf6 4. d3 Bc5 5. f4 d6 6. Nf3) 3. f4 {The Vienna Gambit!} d5 (3... exf4 {Accepting the gambit is a mistake!} 4. e5 Qe7 5. Qe2 Ng8 6. Nf3) 4. fxe5 Nxe4 5. Nf3 {Develop quickly and keep central control.} Bg4 (5... Be7 6. Qe2 Nxc3 7. dxc3 O-O 8. Bf4) 6. Qe2 Nxc3 7. bxc3 Be7 8. d4 *`,
  },
  {
    slug: "queens-gambit-white",
    name: "Queen's Gambit: Mainline Exchange",
    eco: "D35",
    color: "white",
    level: "Intermediate",
    description: "Classical 1.d4 d5 2.c4 repertoire challenging Black's central pawn.",
    pgn: `[Event "Queen's Gambit Repertoire"]
1. d4 d5 2. c4 {Undermine the d5 pawn from the flank.} e6 (2... c6 {Slav Defense} 3. Nf3 Nf6 4. Nc3 dxc4 5. a4 Bf5 6. e3 e6 7. Bxc4) (2... dxc4 {Queen's Gambit Accepted} 3. e4 e5 4. Nf3 exd4 5. Bxc4) 3. Nc3 Nf6 4. cxd5 {The Carlsbad Exchange: fix the pawn structure and play for a minority attack.} exd5 5. Bg5 Be7 6. e3 c6 7. Bd3 Nbd7 8. Qc2 *`,
  },
  {
    slug: "caro-kann-black",
    name: "Caro-Kann Defense: Classical & Advance",
    eco: "B12",
    color: "black",
    level: "Beginner",
    description: "Sound, resilient response to 1.e4 keeping your light-squared bishop active.",
    pgn: `[Event "Caro-Kann Repertoire"]
1. e4 c6 {Prepare d5 while keeping the c8 bishop free.} 2. d4 d5 3. Nc3 (3. e5 {Advance Variation} Bf5 {Develop the bishop outside the pawn chain before playing e6!} 4. Nf3 e6 5. Be2 c5 6. Be3 cxd4 7. Nxd4 Ne7) (3. exd5 {Exchange Variation} cxd5 4. Bd3 Nc6 5. c3 Nf6 6. Bf4 Bg4) 3... dxe4 4. Nxe4 Bf5 {Classical Caro-Kann: challenge the active knight.} 5. Ng3 Bg6 6. h4 h6 7. Nf3 Nd7 8. h5 Bh7 9. Bd3 Bxd3 10. Qxd3 *`,
  },
  {
    slug: "sicilian-najdorf-black",
    name: "Sicilian Najdorf: Dynamic Counterplay",
    eco: "B90",
    color: "black",
    level: "Advanced",
    description: "Sharp, asymmetrical fighting defense against 1.e4 with ...a6 and ...e5.",
    pgn: `[Event "Sicilian Najdorf Repertoire"]
1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 {The Najdorf move: stop Bb5, prepare b5 expansion and e5.} 6. Be3 (6. Bg5 e6 7. f4 Be7 8. Qf3 Qc7 9. O-O-O Nbd7) (6. Be2 e5 7. Nb3 Be7 8. O-O O-O) 6... e5 {Claim central space immediately against the English Attack.} 7. Nb3 Be6 8. f3 Be7 9. Qd2 O-O 10. O-O-O Nbd7 *`,
  },
  {
    slug: "sicilian-dragon-black",
    name: "Sicilian Dragon: Fianchetto Attack",
    eco: "B70",
    color: "black",
    level: "Intermediate",
    description: "Razor-sharp counterattacking setup along the long a1-h8 diagonal and c-file.",
    pgn: `[Event "Sicilian Dragon Repertoire"]
1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 g6 {Unleash the Dragon bishop onto the h8-a1 diagonal.} 6. Be3 Bg7 7. f3 O-O 8. Qd2 Nc6 9. Bc4 Bd7 10. O-O-O Rc8 11. Bb3 Ne5 {Head for c4 to trade off White's dangerous bishop.} *`,
  },
  {
    slug: "kings-indian-black",
    name: "King's Indian Defense: Kingside Storm",
    eco: "E60",
    color: "black",
    level: "Intermediate",
    description: "Hypermodern counterattacking system against 1.d4 targeting White's king.",
    pgn: `[Event "King's Indian Defense"]
1. d4 Nf6 2. c4 g6 3. Nc3 Bg7 4. e4 d6 {Prevent e5 and prepare ...e5 or ...c5.} 5. Nf3 O-O 6. Be2 e5 {Strike at the center before White consolidates.} 7. O-O Nc6 8. d5 Ne7 9. Ne1 Nd7 10. Be3 f5 {Launch the classic kingside pawn storm!} *`,
  },
  {
    slug: "french-defense-black",
    name: "French Defense: Winawer & Classical",
    eco: "C00",
    color: "black",
    level: "Intermediate",
    description: "Counterattack White's d4-e5 pawn chain with ...c5 and ...f6.",
    pgn: `[Event "French Defense Repertoire"]
1. e4 e6 2. d4 d5 3. Nc3 (3. e5 {Advance French} c5 4. c3 Nc6 5. Nf3 Qb6 {Pile up pressure on d4 and b2.}) (3. Nd2 {Tarrasch} c5 4. exd5 exd5 5. Ngf3 Nc6) 3... Bb4 {Winawer Variation: pin the knight and undermine e4.} 4. e5 c5 5. a3 Bxc3+ 6. bxc3 Ne7 7. Qg4 Qc7 8. Qxg7 Rg8 9. Qxh7 cxd4 *`,
  },
];
