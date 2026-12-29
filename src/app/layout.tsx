import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "@fontsource-variable/archivo/wdth.css";
import "@fontsource-variable/sometype-mono/wght.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "Listed: check your Resend DNS records",
  description: "Paste the DNS records Resend gave you and see which are missing, which are wrong, and what to change.",
};
export const viewport: Viewport = { themeColor: "#ffd60a" };

export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
