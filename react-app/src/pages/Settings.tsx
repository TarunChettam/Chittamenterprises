// Settings: business details, UPI IDs, bank accounts, payment modes, Tally
// balances (import + status), backup download / restore, and app details.
import { useEffect, useMemo, useRef, useState } from "react";
import { IconDeviceFloppy, IconDownload, IconPlus, IconStar, IconStarFilled, IconUpload, IconX } from "@tabler/icons-react";
import { Button, Card, Dialog, Field, PageHeader, useToast } from "@/components/kit";
import { RowRemove, Select, Text } from "@/components/forms";
import { useStore } from "@/lib/store";
import { logEvent, normalizeName, saveBalances, saveRecords, saveSettings, turnOnEncryption, type PrintDetails, type Settings as S } from "@/lib/data";
import { parseTallyBalances } from "@/lib/tally";
import { decodeFileText, todayISO } from "@/lib/format";
import { msgDate } from "@/lib/messages";
import { APP_UPDATED, APP_VERSION } from "@/version";
import { cn } from "@/lib/utils";
import { cloudProject as firebaseProjectId } from "@/lib/relay";
import { useCompanies } from "@/lib/companies";
import { partyKey } from "@/lib/parties";

type Upi = S["upiList"][number];
type Bank = S["bankList"][number];

// per-company print details, trimmed, empty ones left out
function cleanPrint(p: S["printDetails"]) {
  const out: Record<string, PrintDetails> = {};
  for (const [k, v] of Object.entries(p || {})) {
    const c: PrintDetails = {};
    for (const f of ["name", "letterhead", "jurisdiction", "bank", "declaration"] as const) { const t = (v?.[f] || "").trim(); if (t) c[f] = t; }
    if (Object.keys(c).length) out[k] = c;
  }
  return Object.keys(out).length ? out : undefined;
}

function Section({ title, subtitle, children, action }: { title: string; subtitle?: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <Card className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-base font-extrabold tracking-tight">{title}</h2>
          {subtitle && <p className="mt-0.5 text-sm text-neutral-500">{subtitle}</p>}
        </div>
        {action}
      </div>
      {children}
    </Card>
  );
}
// Encryption: once on, every record in the database is scrambled with the company
// passphrase; each device asks for it once. It can't be turned off or changed here.
const WINDOWS_MIN = "3.4";
const verAtLeast = (v: string, min: string) => {
  const a = v.split(".").map(Number), b = min.split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  return true;
};
function EncryptionSection() {
  const { crypto, balances } = useStore();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [p1, setP1] = useState("");
  const [p2, setP2] = useState("");
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const pc = String((balances.status as unknown as { pcVersion?: string } | undefined)?.pcVersion || "");
  const pcOld = !!pc && !verAtLeast(pc, WINDOWS_MIN);
  const problem = p1.length < 10 ? "At least 10 characters." : p1 !== p2 ? "The two don't match." : !sure ? "Tick the box to confirm." : "";
  async function go() {
    if (problem) { setError(problem); return; }
    setError("");
    setBusy("Turning on…");
    try {
      const n = await turnOnEncryption(p1, (d, t) => setBusy("Encrypting records… " + d + " / " + t));
      toast("Encryption is on — " + n + " records encrypted.");
      setOpen(false); setP1(""); setP2(""); setSure(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  return (
    <Section title="Encryption" subtitle="Scrambles every record in the database with a passphrase only your team knows, so not even Google can read it.">
      {crypto ? (
        <p className="text-sm text-neutral-700">
          🔐 <b>On</b> since {crypto.setAt ? new Date(crypto.setAt).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—"}
          {crypto.setBy ? " · by " + crypto.setBy : ""}. Each phone, browser and the Windows app asks for the passphrase once.
          History entries from before it was turned on stay as they were.
        </p>
      ) : (
        <>
          <p className="text-sm text-neutral-600">🔓 Off. Data is protected by sign-in and Google's own encryption only.</p>
          <Button variant="secondary" onClick={() => setOpen(true)}>Turn on encryption…</Button>
        </>
      )}
      <Dialog open={open} onClose={() => { if (!busy) setOpen(false); }} title="Turn on encryption"
        footer={<>
          <Button variant="secondary" disabled={!!busy} onClick={() => setOpen(false)}>Cancel</Button>
          <Button disabled={!!busy || pcOld} onClick={go}>{busy || "Encrypt all data"}</Button>
        </>}>
        <p className="text-sm text-neutral-600">
          Choose a passphrase for the whole team. Every device will ask for it once (the old app, the new app, the Windows app).
        </p>
        <p className="rounded-xl bg-rose-50 p-3 text-sm font-medium text-rose-700">
          ⚠ If the passphrase is forgotten on every device, the data <b>cannot be recovered</b> by anyone. Write it down and keep it safe. It can't be changed later from the app.
        </p>
        {pcOld && <p className="rounded-xl bg-amber-50 p-3 text-sm font-medium text-amber-800">The Windows app on the Tally PC is version {pc}. Update it to {WINDOWS_MIN} or later first (tray icon → Check for updates), so Tally sync keeps working.</p>}
        <Field label="Passphrase" hint="At least 10 characters; a few words are easiest to remember">
          <input className="field-input" type="password" autoComplete="new-password" value={p1} onChange={(e) => setP1(e.target.value)} />
        </Field>
        <Field label="Type it again">
          <input className="field-input" type="password" autoComplete="new-password" value={p2} onChange={(e) => setP2(e.target.value)} />
        </Field>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={sure} onChange={(e) => setSure(e.target.checked)} />
          I have written the passphrase down. I understand the data can't be recovered without it.
        </label>
        {error && <p className="text-sm font-medium text-red-600">{error}</p>}
      </Dialog>
    </Section>
  );
}

function DefaultToggle({ on, onClick }: { on?: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className={cn("inline-flex h-11 shrink-0 items-center gap-1 rounded-xl border px-3 text-xs font-bold", on ? "border-amber-300 bg-amber-50 text-amber-700" : "border-neutral-200 text-neutral-500 hover:bg-neutral-50")}>
      {on ? <IconStarFilled size={14} /> : <IconStar size={14} />} Default
    </button>
  );
}

export function Settings() {
  const { settings, settingsLoaded, customers, products, transports, orders, services, receipts, balances, user } = useStore();
  const toast = useToast();
  const [f, setF] = useState<S>(settings);
  const [mode, setMode] = useState("");
  const restoreRef = useRef<HTMLInputElement>(null);
  const balRef = useRef<HTMLInputElement>(null);
  const [balCompany, setBalCompany] = useState("business");
  // every Tally company: Chittam Enterprises, Cash and any added in the Windows app
  const companies = useCompanies();
  // reload the form when the saved settings arrive / change on another device
  useEffect(() => { setF(settings); }, [settings]);

  const setPrint = (key: string, p: Partial<PrintDetails>) => setF((x) => ({ ...x, printDetails: { ...x.printDetails, [key]: { ...x.printDetails?.[key], ...p } } }));
  const setUpi = (i: number, p: Partial<Upi>) => setF((x) => ({ ...x, upiList: x.upiList.map((u, j) => (j === i ? { ...u, ...p } : u)) }));
  const setBank = (i: number, p: Partial<Bank>) => setF((x) => ({ ...x, bankList: x.bankList.map((b, j) => (j === i ? { ...b, ...p } : b)) }));
  const upiRows = f.upiList.length ? f.upiList : [{ upiId: "", payeeName: "" }];
  const bankRows = f.bankList.length ? f.bankList : [{ label: "", accountNo: "", ifsc: "", bankBranch: "" }];

  async function save() {
    // everything else in settings (routes, ledger companies, duplicate marks…) is kept as saved
    const next: S = {
      ...settings,
      businessName: f.businessName.trim() || "Chittam Enterprises",
      address: f.address.trim(),
      upiList: upiRows.filter((u) => u.upiId.trim()).map((u) => ({ upiId: u.upiId.trim(), payeeName: (u.payeeName || "").trim(), isDefault: !!u.isDefault })),
      bankList: bankRows.filter((b) => b.accountNo.trim() || (b.ifsc || "").trim() || (b.bankBranch || "").trim())
        .map((b) => ({ label: (b.label || "").trim(), accountNo: b.accountNo.trim(), ifsc: (b.ifsc || "").trim(), bankBranch: (b.bankBranch || "").trim(), isDefault: !!b.isDefault })),
      paymentModes: f.paymentModes,
      printDetails: cleanPrint(f.printDetails),
    };
    try { await saveSettings(next, settingsLoaded ? settings : null); toast("Settings saved."); }
    catch (e) { toast("Could not save: " + (e as Error).message); }
  }

  /* ---------- Tally balances ---------- */
  const customerKeys = useMemo(() => new Set(customers.map((c) => partyKey(c.name))), [customers]);
  async function importBalances(file: File) {
    try {
      const rows = parseTallyBalances(decodeFileText(await file.arrayBuffer()));
      if (!rows.length) throw new Error("no balances found");
      const map: Record<string, number> = {}, names: Record<string, string> = {};
      let matched = 0;
      const unmatched: string[] = [];
      rows.forEach((r) => {
        const k = normalizeName(r.name);
        map[k] = r.amount; names[k] = r.name;
        if (customerKeys.has(partyKey(k))) matched++; else unmatched.push(r.name);
      });
      const label = companies.find((c) => c.key === balCompany)?.label || (balCompany === "business" ? settings.businessName || "Chittam Enterprises" : "Cash Bill");
      await saveBalances(balCompany, {
        company: balCompany, label, file: file.name, importedAt: new Date().toISOString(), importedBy: user?.email || "",
        matched, unmatched: unmatched.slice(0, 300), balances: map, names,
      });
      toast(label + ": balances updated for " + matched + " customer" + (matched === 1 ? "" : "s") + (unmatched.length ? " (" + unmatched.length + " other names kept)" : "") + ".");
    } catch (e) {
      toast("Couldn't read balances from that file (" + (e as Error).message + "). Export Group Summary → Sundry Debtors, Detailed, as JSON or XML.");
    }
  }

  /* ---------- backup ---------- */
  function downloadBackup() {
    const data = { app: "chittam-message-generator", exportedAt: new Date().toISOString(), customers, products, transports, orders, services, receipts, settings };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url; a.download = "chittam-backup-" + todayISO() + ".json";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    logEvent("backup-export", { customers: customers.length, products: products.length }).catch(() => {});
    toast("Backup downloaded — keep this file somewhere safe.");
  }
  // a restore only adds records that are missing and updates ones that
  // differ; nothing already in the database is removed
  async function restore(file: File) {
    try {
      const data = JSON.parse(decodeFileText(await file.arrayBuffer()));
      if (!data || (!data.customers && !data.products && !data.settings)) throw new Error("bad format");
      const current: Record<string, { id: string }[]> = { customers, products, transports, orders, services, receipts };
      const writes: Parameters<typeof saveRecords>[0] = [];
      let changed = 0;
      for (const coll of Object.keys(current)) {
        for (const item of (data[coll] || []) as { id: string }[]) {
          if (!item?.id) continue;
          const before = current[coll].find((x) => x.id === item.id) || null;
          if (before && JSON.stringify(before) === JSON.stringify({ ...before, ...item })) continue;
          writes.push({ coll, id: item.id, data: { ...(before || {}), ...item }, before }); changed++;
        }
      }
      await saveRecords(writes);
      if (data.settings) await saveSettings({ ...settings, ...data.settings }, settingsLoaded ? settings : null);
      await logEvent("backup-restore", { file: file.name, customers: (data.customers || []).length, products: (data.products || []).length });
      toast("Backup restored — " + changed + " record" + (changed === 1 ? "" : "s") + " added or updated, nothing removed.");
    } catch {
      toast("Couldn't read that file — make sure it's a backup downloaded from this app.");
    }
  }

  const standalone = typeof window !== "undefined" && (matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone);

  return (
    <div>
      <PageHeader icon="setting" eyebrow="App" title="Settings" subtitle="Used in every message. Saved to the database, so every device gets the same settings."
        actions={<Button size="sm" onClick={save}><IconDeviceFloppy size={16} /> Save settings</Button>} />
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <div className="space-y-5">
          <Section title="Business">
            <Field label="Business name"><Text value={f.businessName} onChange={(e) => setF((x) => ({ ...x, businessName: e.target.value }))} /></Field>
            <Field label="Address" hint="Added after the name at the end of messages"><Text value={f.address} onChange={(e) => setF((x) => ({ ...x, address: e.target.value }))} placeholder="e.g. Raichur" /></Field>
          </Section>

          <Section title="UPI IDs" subtitle="The default one goes in Payment Reminders (or all of them, if none is default)."
            action={<Button size="sm" variant="secondary" onClick={() => setF((x) => ({ ...x, upiList: [...upiRows, { upiId: "", payeeName: "" }] }))}><IconPlus size={15} /> UPI</Button>}>
            {upiRows.map((u, i) => (
              <div key={i} className="flex flex-wrap gap-2 sm:flex-nowrap">
                <Text className="min-w-0 flex-1" placeholder="UPI ID e.g. 8151835682-3@axl" value={u.upiId} onChange={(e) => (f.upiList.length ? setUpi(i, { upiId: e.target.value }) : setF((x) => ({ ...x, upiList: [{ ...u, upiId: e.target.value }] })))} />
                <Text className="min-w-0 flex-1" placeholder="Payee name" value={u.payeeName || ""} onChange={(e) => (f.upiList.length ? setUpi(i, { payeeName: e.target.value }) : setF((x) => ({ ...x, upiList: [{ ...u, payeeName: e.target.value }] })))} />
                <DefaultToggle on={u.isDefault} onClick={() => setF((x) => ({ ...x, upiList: upiRows.map((r, j) => ({ ...r, isDefault: j === i })) }))} />
                <RowRemove onClick={() => setF((x) => ({ ...x, upiList: upiRows.filter((_, j) => j !== i) }))} />
              </div>
            ))}
          </Section>

          <Section title="Bank accounts" subtitle="Shown in Payment Reminders."
            action={<Button size="sm" variant="secondary" onClick={() => setF((x) => ({ ...x, bankList: [...bankRows, { label: "", accountNo: "", ifsc: "", bankBranch: "" }] }))}><IconPlus size={15} /> Account</Button>}>
            {bankRows.map((b, i) => {
              const upd = (p: Partial<Bank>) => (f.bankList.length ? setBank(i, p) : setF((x) => ({ ...x, bankList: [{ ...b, ...p }] })));
              return (
                <div key={i} className="space-y-2 rounded-xl border border-neutral-100 bg-neutral-50/60 p-3">
                  <div className="flex gap-2">
                    <Text className="flex-1" placeholder="Label (optional, e.g. Current A/C)" value={b.label || ""} onChange={(e) => upd({ label: e.target.value })} />
                    <DefaultToggle on={b.isDefault} onClick={() => setF((x) => ({ ...x, bankList: bankRows.map((r, j) => ({ ...r, isDefault: j === i })) }))} />
                    <RowRemove onClick={() => setF((x) => ({ ...x, bankList: bankRows.filter((_, j) => j !== i) }))} />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <Text placeholder="Account No." value={b.accountNo} onChange={(e) => upd({ accountNo: e.target.value })} />
                    <Text placeholder="IFSC" value={b.ifsc || ""} onChange={(e) => upd({ ifsc: e.target.value })} />
                  </div>
                  <Text placeholder="Bank name & branch, e.g. Indian Bank, Vasavi Nagar Branch, Raichur" value={b.bankBranch || ""} onChange={(e) => upd({ bankBranch: e.target.value })} />
                </div>
              );
            })}
          </Section>

          <Section title="Invoice & ledger PDFs" subtitle="What each Tally company's invoices and ledger statements print at the top and bottom, as on Tally's own prints.">
            {companies.map((c) => {
              const p = f.printDetails?.[c.key] || {};
              return (
                <div key={c.key} className="space-y-2 rounded-xl border border-neutral-200 p-3">
                  <div className="text-sm font-semibold">{c.icon} {c.label}</div>
                  <Field label="Name printed" hint="As on the Tally print, e.g. Chittam Enterprises - (from 1-Apr-25)"><Text value={p.name || ""} onChange={(e) => setPrint(c.key, { name: e.target.value })} placeholder={c.tallyCompany || c.label} /></Field>
                  <Field label="Lines under the name" hint="One per line: address, UDYAM, Contact, E-Mail. GSTIN and state come from Tally.">
                    <textarea className="field-input min-h-24" value={p.letterhead || ""} onChange={(e) => setPrint(c.key, { letterhead: e.target.value })} placeholder={"#shop no …, Raichur - 584101 / UDYAM : … / Contact : +91-… / E-Mail : … (one per line)"} />
                  </Field>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Field label="Bank on invoices"><Select value={p.bank || ""} onChange={(v) => setPrint(c.key, { bank: v })} options={[{ value: "", label: "None" }, ...bankRows.filter((b) => b.accountNo.trim()).map((b) => ({ value: b.accountNo.trim(), label: (b.label || "Bank") + " - " + b.accountNo.trim() }))]} /></Field>
                    <Field label="Jurisdiction" hint="SUBJECT TO … JURISDICTION"><Text value={p.jurisdiction || ""} onChange={(e) => setPrint(c.key, { jurisdiction: e.target.value })} placeholder="e.g. Raichur" /></Field>
                  </div>
                  <Field label="Declaration" hint="Leave empty for Tally's standard declaration">
                    <textarea className="field-input min-h-16" value={p.declaration || ""} onChange={(e) => setPrint(c.key, { declaration: e.target.value })} />
                  </Field>
                </div>
              );
            })}
          </Section>

          <Section title="Payment modes" subtitle="The choices on Payment Updated and Payments Received.">
            <div className="flex flex-wrap gap-2">
              {f.paymentModes.map((m, i) => (
                <span key={m + i} className="inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-white py-1 pr-1 pl-3 text-sm font-medium">
                  {m}
                  <button onClick={() => setF((x) => ({ ...x, paymentModes: x.paymentModes.filter((_, j) => j !== i) }))} className="rounded-full p-1 text-neutral-400 hover:bg-rose-50 hover:text-rose-600" aria-label={"Remove " + m}><IconX size={13} /></button>
                </span>
              ))}
            </div>
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); const v = mode.trim(); if (v) { setF((x) => ({ ...x, paymentModes: [...x.paymentModes, v] })); setMode(""); } }}>
              <Text className="flex-1" value={mode} onChange={(e) => setMode(e.target.value)} placeholder="Add a mode, e.g. NEFT" />
              <Button type="submit" variant="secondary"><IconPlus size={16} /> Add</Button>
            </form>
          </Section>
          <Button className="w-full lg:hidden" onClick={save}><IconDeviceFloppy size={16} /> Save settings</Button>
        </div>

        <div className="space-y-5">
          <Section title="Tally balances" subtitle="Fill in balances on Payment Updated, Payment Reminder and Balance Confirmation. The Windows app updates these by itself; you can also import a file.">
            {companies.map(({ key: co, label: coLabel, icon }) => {
              const e = balances[co];
              const keys = Object.keys(e?.balances || {});
              const matched = keys.filter((k) => customerKeys.has(partyKey(k))).length;
              const unmatched = keys.filter((k) => !customerKeys.has(partyKey(k))).map((k) => e?.names?.[k] || k).sort();
              const label = co === "cash" ? "Cash Bill" : coLabel;
              return (
                <div key={co} className="rounded-xl border border-neutral-100 bg-neutral-50/60 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold">{icon} {label}</span>
                    <Button size="sm" variant="secondary" onClick={() => { setBalCompany(co); balRef.current?.click(); }}><IconUpload size={15} /> Import file</Button>
                  </div>
                  <p className="mt-1.5 text-sm text-neutral-600">
                    {!e ? "Not imported yet." : (/^Auto from Tally/.test(e.file || "") ? "🔄 Synced automatically from Tally" : "✓ Imported from file") + " · " +
                      (e.importedAt ? new Date(e.importedAt).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "") + " · " + matched + " customers"}
                  </p>
                  {unmatched.length > 0 && (
                    <details className="mt-1 text-xs text-neutral-500">
                      <summary className="cursor-pointer">{unmatched.length} names not in Customers (includes Tally group names) — add a customer with the same name and the balance fills in</summary>
                      <p className="mt-1 max-h-40 overflow-y-auto">{unmatched.join(", ")}</p>
                    </details>
                  )}
                </div>
              );
            })}
            <input ref={balRef} type="file" accept=".json,.xml,application/json,text/xml" hidden onChange={(e) => { const file = e.target.files?.[0]; if (file) importBalances(file); e.target.value = ""; }} />
          </Section>

          <EncryptionSection />

          <Section title="Backup" subtitle="Everything is already in the database. A backup file is an extra copy you keep yourself.">
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={downloadBackup}><IconDownload size={16} /> Download backup</Button>
              <Button variant="secondary" onClick={() => restoreRef.current?.click()}><IconUpload size={16} /> Restore from backup</Button>
            </div>
            <p className="text-xs text-neutral-500">Restoring adds missing records and updates changed ones. It never removes anything.</p>
            <input ref={restoreRef} type="file" accept=".json,application/json" hidden onChange={(e) => { const file = e.target.files?.[0]; if (file) restore(file); e.target.value = ""; }} />
          </Section>

          <Section title="About this app">
            <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
              <dt className="text-neutral-500">Version</dt><dd className="font-semibold">{APP_VERSION}</dd>
              <dt className="text-neutral-500">Last updated</dt><dd className="font-semibold">{msgDate(APP_UPDATED)}</dd>
              <dt className="text-neutral-500">Running as</dt><dd className="font-semibold">{standalone ? "Installed app" : "Website"}</dd>
              <dt className="text-neutral-500">Database</dt><dd className="font-semibold">{firebaseProjectId}</dd>
              <dt className="text-neutral-500">Signed in as</dt><dd className="truncate font-semibold">{user?.email}</dd>
            </dl>
          </Section>
        </div>
      </div>
    </div>
  );
}
