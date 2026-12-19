import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Context War — Placement Eligibility Agent",
  description:
    "Given a question and 30 records, decide whether a student qualifies — citing at most five records, the smallest set that proves the answer.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
