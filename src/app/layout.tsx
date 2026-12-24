import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import { cookies, headers } from "next/headers";
import Script from "next/script";
import "@/styles/globals.css";
import "@/styles/components.css";
import { Navbar } from "@/components/layout/Navbar";
import { TestnetBanner } from "@/components/ui/TestnetBanner";
import { ServiceWorkerRegister } from "@/components/ui/ServiceWorkerRegister";
import { InstallPrompt } from "@/components/ui/InstallPrompt";
import { Providers } from "./providers";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_APP_URL ?? "https://www.lumigift.com"),
  title: {
    default: "Lumigift — Time-Locked Cash Gifts on Stellar",
    template: "%s | Lumigift",
  },
  description:
    "Send cash gifts that stay hidden until a surprise unlock date. Powered by Stellar blockchain and USDC.",
  keywords: ["gifting", "stellar", "usdc", "blockchain", "nigeria", "surprise gift"],
  applicationName: "Lumigift",
  appleWebApp: { capable: true, title: "Lumigift", statusBarStyle: "black-translucent" },
  openGraph: {
    title: "Lumigift — Time-Locked Cash Gifts",
    description: "Send cash gifts that unlock on a surprise date.",
    url: "https://www.lumigift.com",
    siteName: "Lumigift",
    type: "website",
    images: [
      {
        url: "/opengraph-image",
        width: 1200,
        height: 630,
        alt: "Lumigift time-locked cash gifts",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Lumigift — Time-Locked Cash Gifts",
    description: "Send cash gifts that unlock on a surprise date.",
  },
};

export const viewport: Viewport = {
  themeColor: "#6366f1",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  // Theme cookie is written by ThemeToggle; rendering it here avoids a flash of the wrong theme.
  const cookieTheme = (await cookies()).get("theme")?.value;
  const ssrTheme = cookieTheme === "dark" || cookieTheme === "light" ? cookieTheme : undefined;

  return (
    <html
      lang="en"
      className={inter.variable}
      data-theme={ssrTheme}
      suppressHydrationWarning
    >
      <head>
        {/* Propagate the per-request nonce to Next.js Script components so
            their inline bootstrapping scripts satisfy the strict CSP. */}
        <Script
          id="__nonce"
          nonce={nonce}
          strategy="beforeInteractive"
          dangerouslySetInnerHTML={{ __html: "" }}
        />
        {/* Prevent flash of wrong theme — runs before paint */}
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var t=localStorage.getItem('theme');if(t!=='light'&&t!=='dark'){t=window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';}document.documentElement.setAttribute('data-theme',t);}catch(e){document.documentElement.setAttribute('data-theme','light');}})();`,
          }}
        />
      </head>
      <body>
        <Providers>
          {/* Skip link: keyboard users can bypass the navbar and jump straight to main content */}
          <a href="#main-content" className="skip-link">
            Skip to main content
          </a>
          <Navbar />
          <TestnetBanner />
          <ServiceWorkerRegister />
          <InstallPrompt />
          <main id="main-content">{children}</main>
          <footer className="site-footer">
            <nav aria-label="Footer">
              <a
                href="https://status.lumigift.app"
                target="_blank"
                rel="noopener noreferrer"
                className="site-footer__link"
              >
                Service Status
              </a>
            </nav>
          </footer>
        </Providers>
      </body>
    </html>
  );
}
