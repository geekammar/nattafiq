/**
 * /invite/[token] — neutral invitation page. Reveals NOTHING about the
 * group before approval: no title, no offer, no organizer. Redeeming
 * creates a PENDING_APPROVAL participation; the organizer must approve
 * before any access. Signed-out visitors see the sign-in prompt first
 * (redeem requires a verified account, server-enforced).
 */
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getPageActor } from "@/components/actor";
import InviteRedeem from "@/components/invite-redeem";
import { ErrorBox } from "@/components/ui";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "دعوة خاصة — نتفق",
  description: "دعوة خاصة لمجموعة شراء جماعي على نتفق.",
  robots: { index: false, follow: false },
};

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const actor = await getPageActor();
  if (actor === null) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8">
        <div className="mt-6">
          <ErrorBox title="تسجيل الدخول غير متاح حاليًا." message="مزود المصادقة غير مضبوط على هذه البيئة. حاول لاحقًا." />
        </div>
      </div>
    );
  }
  if (!actor.userId) {
    // Return to THIS invite page after sign-in: the sign-in page reads
    // `redirect_url` (validated same-origin by getSafeReturnUrl) and
    // Clerk redirects back to it. Without this the user lands on
    // /account and loses the invitation.
    redirect(`/sign-in?redirect_url=${encodeURIComponent(`/invite/${token}`)}`);
  }
  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
      <InviteRedeem token={token} />
    </div>
  );
}
