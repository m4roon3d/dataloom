import type { Metadata, Viewport } from "next";
import AppShell from "@/components/AppShell";
import { THEME_BOOT } from "@/lib/themes";
import "@fontsource-variable/mona-sans/standard.css";
import "@fontsource/commit-mono/latin-400.css";
import "@fontsource/commit-mono/latin-600.css";
import "./globals.css";

const base = process.env.NEXT_PUBLIC_BASE_PATH || "";

export const metadata: Metadata = {
  title: "dataloom",
  description: "A workbench for data engineers that runs in your browser: schemas, source-to-target mapping, pipelines, lineage, EDI, profiling and SQL. Your data never leaves your device.",
  applicationName: "dataloom",
  manifest: `${base}/manifest.webmanifest`,
  icons: { icon: `${base}/icon.svg`, apple: `${base}/icons/apple-touch-icon.png` },
  appleWebApp: { capable: true, title: "dataloom", statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = {
  themeColor: "#101c18",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="bottle" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} />
      </head>
      <body className="antialiased font-sans">
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
