import type { Metadata } from "next";
import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import { authOptions } from "@/lib/auth";
import pool from "@/lib/db";
import ModerationDashboard from "@/components/admin/ModerationDashboard";

export const metadata: Metadata = { title: "Gift moderation" };

export default async function ModerationPage() {
  const session = await getServerSession(authOptions);
  const userId = (session?.user as { id?: string } | undefined)?.id;
  if (!userId) redirect("/auth/login");

  const result = await pool.query<{ role: string; is_banned: boolean }>(
    "SELECT role, is_banned FROM users WHERE id = $1",
    [userId]
  );
  if (result.rows[0]?.role !== "admin" || result.rows[0]?.is_banned) {
    redirect("/dashboard");
  }

  return (
    <section className="mx-auto w-full max-w-6xl px-4 py-10">
      <header className="mb-8">
        <p className="text-sm font-semibold uppercase tracking-wide text-indigo-600">Admin</p>
        <h1 className="mt-2 text-3xl font-bold text-gray-950">Gift moderation</h1>
        <p className="mt-2 text-gray-600">Review reports and take action on gifts or senders.</p>
      </header>
      <ModerationDashboard />
    </section>
  );
}
