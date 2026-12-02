import { redirect } from "next/navigation";
import { getAppContext } from "@/lib/context";
import { serverApi } from "@/lib/api-server";
import { LiveOnly, PageHeader } from "@/components/ui";
import { ChangePassword, Devices, MobileNumber, type Device } from "./forms";

export const metadata = { title: "My account · MedStar" };

export default async function AccountPage() {
  const ctx = await getAppContext();
  if (ctx.mode === "demo") return <div className="mx-auto max-w-3xl p-6"><PageHeader title="My account" /><LiveOnly what="Your account" /></div>;
  if (!ctx.userId) redirect("/login?next=/account");
  const api = await serverApi();
  const [{ data: s }, { data: devices }] = await Promise.all([
    api.get<{ user: { email: string; phone: string | null } }>("/v1/auth/session"),
    api.get<Device[]>("/v1/auth/sessions"),
  ]);
  return (
    <div className="mx-auto max-w-3xl space-y-6 p-6">
      <PageHeader title="My account" sub={s?.user.email ?? ctx.email ?? ""} />
      <section className="rounded-lg border border-line bg-surface p-4"><h2 className="mb-2 font-semibold">Password</h2><ChangePassword /></section>
      <section className="rounded-lg border border-line bg-surface p-4"><h2 className="mb-1 font-semibold">Mobile number for OTP sign-in</h2>
        <MobileNumber current={s?.user.phone ?? null} enabled={process.env.SMS_LOGIN_ENABLED === "true"} /></section>
      <section className="rounded-lg border border-line bg-surface p-4"><h2 className="mb-2 font-semibold">Signed-in devices</h2><Devices devices={devices ?? []} /></section>
    </div>
  );
}
