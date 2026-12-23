import type { Metadata, Viewport } from "next";
import { BASE_PATH, basePathInitScript, withBase } from "@/lib/base-path";
import { themeInitScript } from "@/lib/theme";
import { ToastHost } from "@/components/ToastHost";
import { CommandPalette } from "@/components/CommandPalette";
import "./globals.css";

export const metadata: Metadata = {
  title: "家里的控制台",
  icons: { icon: withBase("/icons/icon-192.png"), apple: withBase("/icons/apple-touch-icon.png") },
  appleWebApp: { capable: true, title: "控制台" },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", interactiveWidget: "resizes-content" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN" translate="no" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript() }} />
        {BASE_PATH ? <script dangerouslySetInnerHTML={{ __html: basePathInitScript(BASE_PATH) }} /> : null}
      </head>
      <body>
        {children}
        <CommandPalette />
        <ToastHost />
      </body>
    </html>
  );
}
