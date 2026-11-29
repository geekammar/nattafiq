/**
 * Auth middleware — Clerk sessions, Node-free (edge-safe).
 *
 * Protected routes: /account and /admin (and everything under them).
 * Unauthenticated requests to those routes are redirected to /sign-in
 * by Clerk; everything else is public.
 *
 * Fail-closed without keys: when the Clerk publishable key is absent,
 * the Clerk middleware is not installed at all, so public routes keep
 * working — and the protected pages fail closed server-side through the
 * auth adapter (AuthNotConfigured → 503), never by inventing an identity.
 */
import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

const isProtectedRoute = createRouteMatcher(["/account(.*)", "/admin(.*)"]);

const hasClerkKey = Boolean(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY);

export default hasClerkKey
  ? clerkMiddleware(async (auth, req) => {
      if (isProtectedRoute(req)) {
        await auth.protect();
      }
    })
  : () => NextResponse.next();

export const config = {
  matcher: [
    // Skip Next.js internals and static files, always run for the rest.
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    // Always run for API routes.
    "/(api|trpc)(.*)",
  ],
};
