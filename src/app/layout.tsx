import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Chess Recall — Openings, FSRS & Blunder Training",
  description: "Master your opening repertoire with FSRS-4.5 active recall and train on your real game mistakes.",
  applicationName: "Chess Recall",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Chess Recall",
  },
};

export const viewport: Viewport = {
  themeColor: "#12110f",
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
