import NextAuth from "next-auth/next";
import { authOptions } from "@/lib/authOptions";

const isFirebaseStaticExport = process.env.BUILD_FOR_FIREBASE === "1";

export function generateStaticParams() {
  if (!isFirebaseStaticExport) {
    return [];
  }
  return [
    { nextauth: ["signin"] },
    { nextauth: ["signout"] },
    { nextauth: ["session"] },
    { nextauth: ["csrf"] },
    { nextauth: ["providers"] },
    { nextauth: ["callback", "credentials"] },
    { nextauth: ["error"] },
  ];
}

// Next 16 requires `dynamic` to be a static string literal (Turbopack analyzes
// statically at build). NextAuth's API routes need dynamic rendering — without
// this, every call (csrf, providers, callback, error) trips DYNAMIC_SERVER_USAGE.
// Firebase static-export builds are retired (we run a Next.js Node server on Cloud Run); if you need
// to re-enable them, flip this to "auto" and confirm generateStaticParams covers
// every NextAuth path.
export const dynamic = "force-dynamic";

const handler = NextAuth(authOptions);

export { handler as GET, handler as POST };
