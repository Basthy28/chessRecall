import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Chess Recall 2.0 — Openings, FSRS & Blunder Training",
  description: "Master your opening repertoire with FSRS-4.5 active recall and train on your real game mistakes.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className="h-full">
      <body className="min-h-full flex flex-col antialiased">{children}</body>
    </html>
  );
}
