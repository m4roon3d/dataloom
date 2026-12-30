import type { Metadata, Viewport } from "next";
import AppShell from "@/components/AppShell";
import { THEME_BOOT } from "@/lib/themes";
import "./globals.css";

export const metadata: Metadata = {
  title: "dataloom · Data Engineer & Analyst Workbench",
  description: "Local-first workbench: schema and lineage studio, text-to-SQL and pipeline generator, CSV/JSON profiler and a SQL skill arena, all running in your browser.",
  icons: { icon: `${process.env.NEXT_PUBLIC_BASE_PATH || ""}/icon.svg` },
};

export const viewport: Viewport = {
  themeColor: "#07090c",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="midnight" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} />
      </head>
      <body className="antialiased font-sans">
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
