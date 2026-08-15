import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Executive dashboard | GoGoCash Admin",
  description:
    "Leadership view of growth, revenue, partner performance, and operational health, measured from the admin dashboard insights API.",
};

export default function ExecutiveLayout({ children }: { children: ReactNode }) {
  return children;
}
