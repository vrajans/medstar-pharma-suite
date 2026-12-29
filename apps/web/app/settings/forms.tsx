"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { isValidGstin } from "@medstar/core";
import { api } from "@/lib/api";
import { GST_STATES, PINCODE_RE } from "@/lib/india";
import { ROLE_LABEL, type Role } from "@/lib/types";

const input = "mt-1 w-full rounded border border-line px-2 py-1.5";

function useSubmit() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const run = async (fn: () => Promise<string | void>) => {
    setBusy(true); setMsg(null);
    try {
      const ok = await fn();
      setMsg({ kind: "ok", text: ok || "Saved" });
      router.refresh();
    } catch (e) {
      setMsg({ kind: "err", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };
  const note = msg && <p role="status" className={`col-span-full text-sm ${msg.kind === "ok" ? "text-ok" : "text-danger"}`}>{msg.text}</p>;
  return { busy, run, note };
}


export function PharmacistForm({ orgId, disabled }: { orgId: string; disabled?: boolean }) {
  const { busy, run, note } = useSubmit();
  const [f, setF] = useState({ name: "", council: "", regNo: "", validTo: "", pin: "", pin2: "" });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  return (
    <form className="grid grid-cols-3 gap-2 text-sm" onSubmit={(e) => { e.preventDefault(); void run(async () => {
      if (!/^[0-9]{4,6}$/.test(f.pin)) throw new Error("PIN must be 4–6 digits");
      if (f.pin !== f.pin2) throw new Error("PINs do not match");
      const { error } = await api.post(`/v1/orgs/${orgId}/pharmacists`, { name: f.name, council: f.council, regNo: f.regNo, regValidTo: f.validTo || null, pin: f.pin });
      if (error) throw error;
      setF({ name: "", council: "", regNo: "", validTo: "", pin: "", pin2: "" });
      return "Pharmacist registered";
    }); }}>
      <label>Name<input required className={input} value={f.name} onChange={set("name")} /></label>
      <label>State Pharmacy Council<input required className={input} value={f.council} onChange={set("council")} placeholder="Maharashtra State Pharmacy Council" /></label>
      <label>Registration no.<input required className={input} value={f.regNo} onChange={set("regNo")} /></label>
      <label>Registration valid to<input type="date" className={input} value={f.validTo} onChange={set("validTo")} /></label>
      <label>Approval PIN<input required type="password" inputMode="numeric" maxLength={6} className={input} value={f.pin} onChange={set("pin")} /></label>
      <label>Confirm PIN<input required type="password" inputMode="numeric" maxLength={6} className={input} value={f.pin2} onChange={set("pin2")} /></label>
      <button disabled={busy || disabled} className="col-span-full justify-self-start rounded bg-brand-700 px-3 py-1.5 text-white disabled:opacity-50">Add pharmacist</button>
      {note}
    </form>
  );
}

export function LicenceForm({ orgId, stores, disabled }: { orgId: string; stores: Array<{ id: string; label: string }>; disabled?: boolean }) {
  const { busy, run, note } = useSubmit();
  const [f, setF] = useState({ storeId: stores[0]?.id ?? "", kind: "Form 20 (retail, non-Schedule C/C1)", number: "", validFrom: "", validTo: "" });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  return (
    <form className="grid grid-cols-5 gap-2 text-sm" onSubmit={(e) => { e.preventDefault(); void run(async () => {
      const { error } = await api.post(`/v1/orgs/${orgId}/licences`, { storeId: f.storeId, kind: f.kind, number: f.number.trim(), validFrom: f.validFrom || null, validTo: f.validTo || null });
      if (error) throw error;
      setF((x) => ({ ...x, number: "", validFrom: "", validTo: "" }));
      return "Licence added";
    }); }}>
      <label>Store<select className={input} value={f.storeId} onChange={set("storeId")}>{stores.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
      <label>Type<select className={input} value={f.kind} onChange={set("kind")}>
        {["Form 20 (retail, non-Schedule C/C1)", "Form 21 (retail, Schedule C/C1)", "Form 20F (Schedule X)", "Form 20B / 21B (wholesale)", "FSSAI", "Shop & Establishment", "Other"].map((k) => <option key={k}>{k}</option>)}
      </select></label>
      <label>Number<input required className={input} value={f.number} onChange={set("number")} /></label>
      <label>Valid from<input type="date" className={input} value={f.validFrom} onChange={set("validFrom")} /></label>
      <label>Valid to<input type="date" required className={input} value={f.validTo} onChange={set("validTo")} /></label>
      <button disabled={busy || disabled} className="col-span-full justify-self-start rounded bg-brand-700 px-3 py-1.5 text-white disabled:opacity-50">Add licence</button>
      {note}
    </form>
  );
}

const INVITABLE: Role[] = ["admin", "pharmacist", "billing", "purchase", "accountant", "rider", "auditor"];

export function InviteForm({ orgId, stores, canInviteOwner, disabled }: { orgId: string; stores: Array<{ id: string; label: string }>; canInviteOwner: boolean; disabled?: boolean }) {
  const { busy, run, note } = useSubmit();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("billing");
  const [storeId, setStoreId] = useState<string>("all");
  const [disc, setDisc] = useState("5");
  const [link, setLink] = useState<string | null>(null);
  return (
    <form className="grid grid-cols-5 gap-2 text-sm" onSubmit={(e) => { e.preventDefault(); void run(async () => {
      const { data, error } = await api.post<{ token: string }>(`/v1/orgs/${orgId}/invitations`, { email, role, storeIds: storeId === "all" ? null : [storeId], maxDiscountPct: Number(disc) || 0 });
      if (error) throw error;
      setLink(`${window.location.origin}/invite/${data!.token}`);
      setEmail("");
      return "Invitation created — share the link below";
    }); }}>
      <label className="col-span-2">Email<input type="email" required className={input} value={email} onChange={(e) => setEmail(e.target.value)} /></label>
      <label>Role<select className={input} value={role} onChange={(e) => setRole(e.target.value as Role)}>
        {(canInviteOwner ? (["owner", ...INVITABLE] as Role[]) : INVITABLE).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
      </select></label>
      <label>Store access<select className={input} value={storeId} onChange={(e) => setStoreId(e.target.value)}>
        <option value="all">All stores</option>{stores.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
      </select></label>
      <label>Max discount %<input type="number" min={0} max={100} className={input} value={disc} onChange={(e) => setDisc(e.target.value)} /></label>
      <button disabled={busy || disabled} className="col-span-full justify-self-start rounded bg-brand-700 px-3 py-1.5 text-white disabled:opacity-50">Invite</button>
      {note}
      {link && <p className="col-span-full flex items-center gap-2"><code className="rounded bg-canvas px-2 py-1 text-xs">{link}</code>
        <button type="button" className="text-brand-700 underline" onClick={() => navigator.clipboard.writeText(link)}>Copy</button>
        <span className="text-xs text-muted">Valid 7 days. Email/WhatsApp delivery arrives with the notifications Edge Function.</span></p>}
    </form>
  );
}

export function MemberToggle({ orgId, userId, active }: { orgId: string; userId: string; active: boolean }) {
  const { busy, run } = useSubmit();
  return (
    <button disabled={busy} className="text-xs text-brand-700 underline disabled:opacity-50"
      onClick={() => void run(async () => {
        const { error } = await api.post(`/v1/orgs/${orgId}/members/${userId}/active`, { active: !active });
        if (error) throw error;
      })}>{active ? "Deactivate" : "Reactivate"}</button>
  );
}

export interface StoreDefaults { stateCode: string; gstin: string | null; gstScheme: string }

/** Add a branch. Defaults to the first store's state, GSTIN and scheme — the usual case of a second shop registered
 *  as an additional place of business under the same GSTIN (one GST return, stock transfers on a delivery challan). */
export function AddStoreForm({ orgId, defaults, existingCodes, disabled }: { orgId: string; defaults: StoreDefaults; existingCodes: string[]; disabled?: boolean }) {
  const { busy, run, note } = useSubmit();
  const blank = { code: "", name: "", stateCode: defaults.stateCode, gstScheme: defaults.gstScheme, gstin: defaults.gstin ?? "", address: "", pincode: "", phone: "" };
  const [f, setF] = useState(blank);
  const [open, setOpen] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setF((x) => ({ ...x, [k]: k === "code" || k === "gstin" ? e.target.value.toUpperCase() : e.target.value }));
  if (!open) return <button type="button" disabled={disabled} onClick={() => setOpen(true)} className="mt-3 rounded bg-brand-700 px-3 py-1.5 text-sm text-white disabled:opacity-50">Add branch</button>;
  const sameGstin = !!f.gstin && f.gstin === defaults.gstin;
  return (
    <form className="mt-3 grid grid-cols-4 gap-3 border-t border-line pt-3 text-sm" onSubmit={(e) => { e.preventDefault(); void run(async () => {
      if (!/^[A-Z0-9]{1,5}$/.test(f.code)) throw new Error("Store code: 1–5 letters/digits, printed on every invoice number (e.g. MS2)");
      if (existingCodes.includes(f.code)) throw new Error(`Store code ${f.code} is already used`);
      if (!f.name.trim()) throw new Error("Enter the branch name");
      if (!/^\d{2}$/.test(f.stateCode)) throw new Error("Choose the state");
      if (f.gstScheme === "regular" && !f.gstin) throw new Error("A regular GST dealer needs a GSTIN");
      if (f.gstin && !isValidGstin(f.gstin)) throw new Error("GSTIN is not valid (checksum failed)");
      if (f.gstin && f.gstin.slice(0, 2) !== f.stateCode) throw new Error("GSTIN state code does not match the selected state");
      if (!f.address.trim()) throw new Error("Enter the address");
      if (!PINCODE_RE.test(f.pincode)) throw new Error("Pincode must be 6 digits");
      const { error } = await api.post(`/v1/orgs/${orgId}/stores`, { store: { ...f, gstin: f.gstin || null, phone: f.phone || null } });
      if (error) throw error;
      setF(blank); setOpen(false);
      return `Branch ${f.code} added. Next: add its drug licence (Form 20/21) below, and give staff access in Team. Switch store from the top bar.`;
    }); }}>
      <label>Store code (invoice prefix)<input className={input} value={f.code} onChange={set("code")} maxLength={5} placeholder="MS2" /></label>
      <label className="col-span-3">Branch name<input className={input} value={f.name} onChange={set("name")} placeholder="Medstar Pharmacy — Velachery" /></label>
      <label>State
        <select className={input} value={f.stateCode} onChange={set("stateCode")}>
          <option value="">Select…</option>
          {GST_STATES.map(([c, n]) => <option key={c} value={c}>{c} · {n}</option>)}
        </select>
      </label>
      <label>GST scheme
        <select className={input} value={f.gstScheme} onChange={set("gstScheme")}>
          <option value="regular">Regular (Tax Invoice)</option>
          <option value="composition">Composition (Bill of Supply)</option>
        </select>
      </label>
      <label className="col-span-2">GSTIN<input className={input} value={f.gstin} onChange={set("gstin")} maxLength={15} />
        <span className="text-xs text-muted">{sameGstin ? "Same GSTIN as your first store: add this address as an additional place of business on the GST portal. One combined GST return." : f.gstin ? "Separate GSTIN: separate GST returns; transfers to it need a tax invoice." : ""}</span></label>
      <label className="col-span-2">Address<textarea className={input} rows={2} value={f.address} onChange={set("address")} /></label>
      <label>Pincode<input className={input} value={f.pincode} onChange={set("pincode")} inputMode="numeric" maxLength={6} /></label>
      <label>Phone<input className={input} value={f.phone} onChange={set("phone")} inputMode="tel" /></label>
      <div className="col-span-4 flex gap-2">
        <button disabled={busy} className="rounded bg-brand-700 px-3 py-1.5 text-white disabled:opacity-50">{busy ? "Adding…" : "Add branch"}</button>
        <button type="button" onClick={() => setOpen(false)} className="rounded border border-line px-3 py-1.5">Cancel</button>
      </div>
      {note}
    </form>
  );
}

/** Owner/admin: set a new approval PIN for a pharmacist who forgot theirs (also ends a 15-minute lockout). Others need the current PIN. */
export function PinResetButton({ pharmacistId, name, isAdmin, disabled }: { pharmacistId: string; name: string; isAdmin: boolean; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ current: "", pin: "", pin2: "" });
  const { busy, run, note } = useSubmit();
  const digits = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value.replace(/\D/g, "").slice(0, 6) });
  if (!open) return <button type="button" disabled={disabled} className="text-xs text-brand-700 underline disabled:opacity-40" onClick={() => setOpen(true)}>{isAdmin ? "Reset PIN" : "Change PIN"}</button>;
  return (
    <form className="mt-1 flex flex-wrap items-end gap-2 text-xs" onSubmit={(e) => {
      e.preventDefault();
      void run(async () => {
        if (!/^\d{4,6}$/.test(f.pin)) throw new Error("PIN must be 4–6 digits");
        if (f.pin !== f.pin2) throw new Error("PINs do not match");
        const { error } = await api.post(`/v1/pharmacists/${pharmacistId}/pin`, { newPin: f.pin, ...(isAdmin ? {} : { currentPin: f.current }) });
        if (error) throw error;
        setF({ current: "", pin: "", pin2: "" });
        return `New PIN set for ${name}. Hand it over in person; it is not shown again.`;
      });
    }}>
      {!isAdmin && <label>Current PIN<input required type="password" inputMode="numeric" autoComplete="off" className="mt-0.5 block w-20 rounded border border-line px-1 py-0.5" value={f.current} onChange={digits("current")} /></label>}
      <label>New PIN<input required type="password" inputMode="numeric" autoComplete="new-password" className="mt-0.5 block w-20 rounded border border-line px-1 py-0.5" value={f.pin} onChange={digits("pin")} /></label>
      <label>Confirm<input required type="password" inputMode="numeric" autoComplete="new-password" className="mt-0.5 block w-20 rounded border border-line px-1 py-0.5" value={f.pin2} onChange={digits("pin2")} /></label>
      <button disabled={busy} className="rounded bg-brand-700 px-2 py-1 text-white disabled:opacity-50">{busy ? "Saving…" : "Save"}</button>
      <button type="button" className="rounded border border-line px-2 py-1" onClick={() => setOpen(false)}>Cancel</button>
      {note}
    </form>
  );
}
