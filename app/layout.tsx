import type { Metadata } from "next";
import "./globals.css";

const description =
  "Given a question and 30 records, decide whether a student qualifies — citing at most five records, the smallest set that proves the answer. Final policy beats draft, corrections beat old records, messages never outrank proof.";

export const metadata: Metadata = {
  metadataBase: new URL(
    "https://context-war-mdradyan30-4922s-projects.vercel.app",
  ),
  title: "Context War — Placement Eligibility Agent",
  description,
  openGraph: {
    title: "Context War — Placement Eligibility Agent",
    description,
    type: "website",
    url: "/",
    siteName: "Context War",
  },
  twitter: {
    card: "summary",
    title: "Context War — Placement Eligibility Agent",
    description,
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
