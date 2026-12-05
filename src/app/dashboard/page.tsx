/**
 * /dashboard — legacy / typed entry point. No page in the app links here
 * (verified 2026-12-02: zero "/dashboard" references in src/, tests/,
 * docs/ — the live B01 acceptance found it only because the URL was
 * typed directly, and it 404'd). It exists only so a bookmarked or
 * typed URL lands somewhere useful instead of a 404.
 *
 * Role-based redirect (B02 repair, workstream 5 — usability):
 *  - guest ............ -> /sign-in?redirect_url=/dashboard (the sign-in
 *    page validates the return URL same-origin via getSafeReturnUrl)
 *  - admin ............ -> /admin/console (the founder console)
 *  - organizer ........ -> /my-groups (the organizer dashboard hub;
 *    owners land here, and it also lists groups they participate in)
 *  - participant ...... -> /my-reservations (owns no group, has >= 1
 *    reservation)
 *  - signed-in, neither -> /my-groups (the hub; its empty state links
 *    to creating a group)
 *  - signed-in but unverified -> verify-email error state, NOT a
 *    sign-in redirect (that would loop: Clerk already holds the session)
 *
 * "Organizer" means listMyGroups returns at least one row with role
 * OWNER — mere presence in that list is NOT enough, because it also
 * lists groups the user only participates in (role PARTICIPANT), and
 * such a user is a participant (-> /my-reservations). The list is
 * capped at 50 rows, the same page size /my-groups itself uses; an
 * owner with more than 50 groups who also has reservations could land
 * on /my-reservations instead — a misroute, never a 404.
 *
 * Fail closed: auth unavailable or a service error renders an error
 * box instead of redirecting anywhere blind.
 */
import { redirect } from "next/navigation";
import { ApiError } from "@/shared/errors";
import { getPageActor } from "@/components/actor";
import { listMyGroups } from "@/modules/groups/service";
import { listMyParticipations } from "@/modules/participation/service";
import { ErrorBox } from "@/components/ui";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function DashboardRedirectPage() {
  const actor = await getPageActor();
  if (actor === null) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8">
        <h1 className="text-3xl">لوحة التحكم</h1>
        <div className="mt-6">
          <ErrorBox title="تسجيل الدخول غير متاح حاليًا." message="مزود المصادقة غير مضبوط على هذه البيئة. حاول لاحقًا." />
        </div>
      </div>
    );
  }
  // Signed-in but unverified users are NOT sent back to sign-in (that
  // would loop: Clerk already has their session and would return them
  // here). They fall through to the service calls, which reject
  // unverified actors; the catch below renders the verify-email state.
  if (!actor.userId) redirect("/sign-in?redirect_url=%2Fdashboard");
  if (actor.isAdmin) redirect("/admin/console");

  let target: string | null = null;
  let failure: { title: string; message: string } | null = null;
  try {
    // limit 50 = the /my-groups page size; see the header comment.
    const groups = await listMyGroups(actor, { limit: 50, cursor: null });
    if (groups.data.some((g) => g.role === "OWNER")) {
      target = "/my-groups";
    } else {
      const participations = await listMyParticipations(actor);
      target =
        participations.length > 0 || groups.data.length > 0 ? "/my-reservations" : "/my-groups";
    }
  } catch (err) {
    // NOTE: redirect() works by THROWING, so it must never be called
    // inside this try — a catch here would swallow the redirect and
    // render this error box instead. The redirect happens below, after
    // the try/catch has settled.
    failure =
      err instanceof ApiError && err.code === "UNAUTHORIZED"
        ? {
            title: "تعذّر تحميل لوحتك.",
            message: "برجاء تأكيد بريدك الإلكتروني لتفعيل حسابك بالكامل.",
          }
        : {
            title: "تعذّر تحميل لوحتك.",
            message: err instanceof ApiError ? err.message : "حاول مجددًا لاحقًا.",
          };
  }
  if (failure) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8">
        <h1 className="text-3xl">لوحة التحكم</h1>
        <div className="mt-6">
          <ErrorBox title={failure.title} message={failure.message} />
        </div>
      </div>
    );
  }
  if (target) redirect(target);
  // Unreachable: every path above either renders, redirects, or sets
  // a target. Kept so a future edit cannot silently render nothing.
  redirect("/my-groups");
}
