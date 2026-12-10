// PDFs laid out like Tally's own prints: the ledger account, a tax invoice
// (sales, purchase, credit / debit notes with items) and accounting vouchers
// (receipt, payment, journal, contra). The full voucher comes from Tally
// through the Windows app; elsewhere a voucher is printed from the synced summary.
import type { PrintDetails, Settings, TallyVoucher } from "./data";
import type { LedgerPart } from "./ledger";
import { amountInWords, lib, plain, type Doc } from "./pdf";
import { desktopRequest, inDesktopApp } from "./desktop";
import { askTallyPc } from "./tallyask";
import { todayISO } from "./format";

export interface VoucherItem { name: string; desc?: string[]; hsn?: string; qty: number; unit?: string; rate: number; per?: string; discount?: number; amount: number; gst?: number }
export interface VoucherLedger { name: string; amount: number; party?: boolean; itemLedger?: boolean; bills?: { name: string; type: string; amount: number }[]; bank?: { type: string; number: string; date: string; bank: string }[] }
export interface VoucherDetail {
  type: string; number: string; date: string; party: string; buyer?: string; address?: string[]; gstin?: string; state?: string; pincode?: string; placeOfSupply?: string;
  consignee?: string; consigneeGstin?: string; consigneeState?: string; consigneeAddress?: string[]; cmpGstin?: string; cmpState?: string;
  reference?: string; referenceDate?: string; orderRef?: string; terms?: string; dispatchDoc?: string; dispatchedThrough?: string; destination?: string; vehicle?: string;
  ewayBill?: string; irn?: string; narration?: string; items: VoucherItem[]; ledgers: VoucherLedger[];
  summary?: boolean;   // built from the synced summary, not from Tally
}

// Tally's date style: 11-Nov-26
const M = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const tdate = (iso?: string) => { if (!iso) return ""; const [y, m, d] = iso.split("-"); return Number(d) + "-" + M[Number(m) - 1] + "-" + y.slice(2); };
const amt = (n: number) => (Math.round(Math.abs(n) * 100) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qty = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(3).replace(/0+$/, ""));
const STATE_CODES: Record<string, string> = { "29": "Karnataka", "36": "Telangana", "37": "Andhra Pradesh", "33": "Tamil Nadu", "32": "Kerala", "27": "Maharashtra", "30": "Goa" };
const stateCode = (gstin?: string) => (gstin && /^\d\d/.test(gstin) ? gstin.slice(0, 2) : "");

const companyName = (s: Settings) => plain(s.businessName || "Chittam Enterprises");
const companyLines = (s: Settings) => plain(s.address || "").split(/\n|,\s*(?=\S)/).map((x) => x.trim()).filter(Boolean);
// what one Tally company prints (Settings → Invoice & ledger PDFs); the business name and address when not set
const pd = (s: Settings, account?: string): PrintDetails => (account && s.printDetails?.[account]) || {};
const printName = (s: Settings, account?: string, fallback?: string) => plain(pd(s, account).name || fallback || companyName(s));
const letterLines = (s: Settings, account?: string) => {
  const l = pd(s, account).letterhead;
  return l ? plain(l).split("\n").map((x) => x.trim()).filter(Boolean) : companyLines(s);
};
// "Chittam Enterprises - (from 1-Apr-25)" → "Chittam Enterprises" (the bank account holder)
const holderName = (n: string) => n.replace(/\s*-\s*(\(.*\)|\d{4}(-\d{2,4})?)\s*$/, "").trim();
const panOf = (gstin?: string) => (gstin && gstin.length === 15 ? gstin.slice(2, 12) : "");
const pct = (r: number) => (Number.isInteger(r) ? r + "%" : r.toFixed(2) + "%");

export const isInvoice = (v: VoucherDetail) => v.items.length > 0;
// Tally titles an invoice with its voucher type ("Haier Sales"); plain "Sales" prints "Sales Invoice"
export const voucherTitle = (v: VoucherDetail) => {
  if (isInvoice(v)) {
    const t = plain(v.type || "").trim();
    if (/^sales$/i.test(t)) return "Sales Invoice";
    if (/^purchase$/i.test(t)) return "Purchase Voucher";
    return t || (v.cmpGstin ? "Tax Invoice" : "Invoice");
  }
  if (/receipt/i.test(v.type)) return "Receipt Voucher";
  if (/payment/i.test(v.type)) return "Payment Voucher";
  if (/contra/i.test(v.type)) return "Contra Voucher";
  if (/journal/i.test(v.type)) return "Journal Voucher";
  return v.type || "Voucher";
};

// ------------------------------------------------------------------ fetching

let req = 0;
// the full voucher from Tally: straight from Tally on the Tally PC (Windows app);
// on a phone or another browser, asked of the Tally PC through the cloud
export async function fetchVoucher(account: string, id: string, date: string): Promise<VoucherDetail | null> {
  if (!id) return null;
  if (import.meta.env.DEV && new URLSearchParams(location.search).has("demo")) return (await import("./demo")).demoVoucherDetail(id);
  if (!inDesktopApp()) return askTallyPc<VoucherDetail>({ kind: "voucher", account, id, date });
  const reqId = String(++req);
  const r = await desktopRequest<{ ok: boolean; error?: string; voucher?: VoucherDetail; reqId: string }>(
    { type: "tally-voucher", key: account, id, date, reqId }, "tally-voucher", 30000);
  if (!r.ok || !r.voucher) throw new Error(r.error || "Tally didn't return the voucher.");
  return r.voucher;
}

// the synced one-line summary as a voucher (phones, browsers)
export function summaryVoucher(v: TallyVoucher): VoucherDetail {
  const party = { name: v.p, amount: v.dr ? -v.a : v.a, party: true };
  const others = (v.via || "").split(/,\s*/).filter(Boolean);
  return {
    type: v.t, number: v.n, date: v.d, party: v.p, narration: v.nar, items: [], summary: true,
    ledgers: [party, ...(others.length ? [{ name: others.join(", "), amount: -party.amount }] : [])],
  };
}

// ------------------------------------------------------------------ drawing helpers

type Box = { x: number; y: number; w: number; h: number };
function text(doc: Doc, s: string, x: number, y: number, o: { bold?: boolean; italic?: boolean; size?: number; align?: "left" | "right" | "center"; color?: number; maxW?: number } = {}) {
  doc.setFont("helvetica", o.bold && o.italic ? "bolditalic" : o.bold ? "bold" : o.italic ? "italic" : "normal"); doc.setFontSize(o.size || 8); doc.setTextColor(o.color ?? 0);
  const lines = o.maxW ? (doc.splitTextToSize(plain(s), o.maxW) as string[]) : [plain(s)];
  doc.text(lines, x, y, { align: o.align || "left" });
  return lines.length * (o.size || 8) * 0.42;
}
const rect = (doc: Doc, b: Box) => { doc.setDrawColor(0); doc.setLineWidth(0.25); doc.rect(b.x, b.y, b.w, b.h); };

// account: the Tally company (its print details); contact: the party's mobile
export interface PrintOpts { account?: string; contact?: string }

// a label over a value, in one cell of the header grid (the value in bold)
function cell(doc: Doc, b: Box, label: string, value: string, right?: [string, string]) {
  rect(doc, b);
  text(doc, label, b.x + 1.2, b.y + 3.2, { size: 7 });
  if (value) text(doc, value, b.x + 1.2, b.y + 6.9, { bold: true, size: 8, maxW: right ? b.w / 2 - 2 : b.w - 2.4 });
  // e-Way Bill No. shares the Invoice No. cell, as on Tally's print
  if (right) { text(doc, right[0], b.x + b.w / 2, b.y + 3.2, { size: 7 }); if (right[1]) text(doc, right[1], b.x + b.w / 2, b.y + 6.9, { bold: true, size: 8 }); }
}

// "Label : value" lines with the values lined up, as in Tally's party block
function pairs(doc: Doc, rows: [string, string][], x: number, y: number, w: number, size = 8) {
  for (const [k, val] of rows) {
    if (!val) continue;
    text(doc, k, x, y, { size });
    y += text(doc, ": " + val, x + 24, y, { size, maxW: w - 25 });
  }
  return y;
}

// party block: "Buyer (Bill to)", the name in bold, address, then GSTIN, state, place of supply, contact
function partyLines(v: VoucherDetail, consignee: boolean, o: PrintOpts) {
  const gstin = consignee ? v.consigneeGstin || "" : v.gstin || "";
  const state = (consignee ? v.consigneeState : v.state) || STATE_CODES[stateCode(gstin)] || "";
  return {
    name: plain(consignee ? v.consignee || "" : v.buyer || v.party),
    address: (consignee ? v.consigneeAddress || [] : v.address || []).map(plain).filter(Boolean),
    rows: [
      ["GSTIN/UIN", gstin], ["State Name", state ? state + (stateCode(gstin) ? ", Code : " + stateCode(gstin) : "") : ""],
      ...(consignee ? [] : [["Place of Supply", v.placeOfSupply || state], ["Contact", o.contact || ""]]),
    ] as [string, string][],
  };
}
const partyHeight = (doc: Doc, p: ReturnType<typeof partyLines>, w: number) => {
  doc.setFontSize(8);
  const addr = p.address.reduce((t, l) => t + (doc.splitTextToSize(l, w - 2.4) as string[]).length, 0);
  return 4 + 4.2 + addr * 3.4 + p.rows.filter((r) => r[1]).length * 3.6 + 2.5;
};
function partyBlock(doc: Doc, b: Box, title: string, p: ReturnType<typeof partyLines>) {
  rect(doc, b);
  let y = b.y + 3.3;
  text(doc, title, b.x + 1.2, y, { size: 7 }); y += 4;
  y += text(doc, p.name, b.x + 1.2, y, { bold: true, size: 8.5, maxW: b.w - 2.4 });
  for (const l of p.address) y += text(doc, l, b.x + 1.2, y, { size: 8, maxW: b.w - 2.4 });
  pairs(doc, p.rows, b.x + 1.2, y + 0.3, b.w - 2.4);
}

// ------------------------------------------------------------------ tax invoice

// Tally's invoice print: seller, buyer (and consignee when it differs) beside the
// details grid; items with Rate (Incl. of Tax); tax and round off lines; HSN-wise
// tax table; PAN, declaration, bank details, signatory and jurisdiction
export async function invoicePdf(s: Settings, v: VoucherDetail, o: PrintOpts = {}) {
  const { jsPDF, autoTable } = await lib();
  const doc = new jsPDF({ unit: "mm", format: "a4" }) as Doc;
  const W = doc.internal.pageSize.getWidth(), PH = doc.internal.pageSize.getHeight(), L = 10, R = W - 10, CW = R - L;
  const lw = 104, rw = CW - lw, cw = rw / 2, xr = L + lw;
  const p = pd(s, o.account), name = printName(s, o.account);
  text(doc, voucherTitle(v), W / 2, 10.5, { bold: true, size: 11, align: "center" });
  if (v.irn) text(doc, "IRN : " + v.irn, L, 14, { size: 6.5 });
  const top = v.irn ? 16 : 13;

  // seller block
  const letter = letterLines(s, o.account);
  const sellerRows = [...(v.cmpGstin ? ["GSTIN/UIN: " + v.cmpGstin] : []),
    ...(v.cmpState ? ["State Name : " + v.cmpState + (stateCode(v.cmpGstin) ? ", Code : " + stateCode(v.cmpGstin) : "")] : [])];
  const cH = 5 + letter.length * 3.3 + sellerRows.length * 3.7 + 2.5;
  rect(doc, { x: L, y: top, w: lw, h: cH });
  let y = top + 4.2;
  y += text(doc, name, L + 1.2, y, { bold: true, size: 8.5, maxW: lw - 2.4 });
  for (const l of letter) { text(doc, l, L + 1.2, y, { size: 7.5 }); y += 3.3; }
  for (const l of sellerRows) { text(doc, l, L + 1.2, y + 0.3, { size: 8 }); y += 3.7; }

  // consignee only when it is someone else
  const buyer = partyLines(v, false, o), cons = partyLines(v, true, o);
  const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, "");
  const showCons = !!cons.name && (norm(cons.name) !== norm(buyer.name) || (cons.address.length > 0 && norm(cons.address.join("")) !== norm(buyer.address.join(""))));
  const consH = showCons ? partyHeight(doc, cons, lw) : 0;
  let buyH = partyHeight(doc, buyer, lw);

  // right: the details grid, then Terms of Delivery to the bottom
  const gh = 9.2;
  const grid: [string, string, [string, string]?][] = [
    [/credit|debit/i.test(v.type) ? "Note No." : "Invoice No.", v.number, /credit|debit/i.test(v.type) ? undefined : ["e-Way Bill No.", v.ewayBill || ""]], ["Dated", tdate(v.date)],
    ["Delivery Note", ""], ["Mode/Terms of Payment", v.terms || ""],
    ["Reference No. & Date.", [v.reference, tdate(v.referenceDate)].filter(Boolean).join(" dt. ")], ["Other References", ""],
    ["Buyer's Order No.", v.orderRef || ""], ["Dated", ""],
    ["Dispatch Doc No.", v.dispatchDoc || ""], ["Delivery Note Date", ""],
    ["Dispatched through", v.dispatchedThrough || ""], ["Destination", v.destination || ""],
    ["Bill of Lading/LR-RR No.", ""], ["Motor Vehicle No.", v.vehicle || ""],
  ];
  const gridH = 7 * gh;
  const headH = Math.max(cH + consH + buyH, gridH + 14);
  buyH = headH - cH - consH;   // the buyer block runs to the bottom of the header
  if (showCons) partyBlock(doc, { x: L, y: top + cH, w: lw, h: consH }, "Consignee (Ship to)", cons);
  partyBlock(doc, { x: L, y: top + cH + consH, w: lw, h: buyH }, "Buyer (Bill to)", buyer);
  grid.forEach(([k, val, right], i) => cell(doc, { x: xr + (i % 2) * cw, y: top + Math.floor(i / 2) * gh, w: cw, h: gh }, k, val, right));
  rect(doc, { x: xr, y: top + gridH, w: rw, h: headH - gridH });
  text(doc, "Terms of Delivery", xr + 1.2, top + gridH + 3.2, { size: 7 });
  y = top + headH;

  // items, then the tax / other ledger lines, then the total
  const extras = v.ledgers.filter((l) => !l.party && !l.itemLedger && Math.abs(l.amount) > 0.004);
  const sign = v.ledgers.find((l) => l.itemLedger)?.amount ?? 1;
  const itemsTotal = v.items.reduce((t, i) => t + i.amount, 0);
  const extraTotal = extras.reduce((t, l) => t + (Math.sign(l.amount) === Math.sign(sign) ? Math.abs(l.amount) : -Math.abs(l.amount)), 0);
  const partyLine = v.ledgers.find((l) => l.party);
  const grand = partyLine ? Math.abs(partyLine.amount) : itemsTotal + extraTotal;
  const units = new Set(v.items.map((i) => i.unit || ""));
  const totalQty = v.items.reduce((t, i) => t + i.qty, 0);
  const incl = v.items.some((i) => i.gst);
  const B = { fontStyle: "bold" }, BI = { fontStyle: "bolditalic" };
  const row = (c: unknown[]) => (incl ? c : [...c.slice(0, 4), ...c.slice(5)]);
  const body: unknown[][] = [];
  v.items.forEach((i, n) => {
    body.push(row([String(n + 1), { content: plain(i.name), styles: B }, i.hsn || "", { content: i.qty ? qty(i.qty) + " " + (i.unit || "") : "", styles: B },
      i.gst && i.rate ? amt(i.rate * (1 + i.gst / 100)) : "", i.rate ? amt(i.rate) : "", i.per || i.unit || "", i.discount ? i.discount + " %" : "", { content: amt(i.amount), styles: B }]));
    if (i.desc?.length) body.push(row(["", { content: plain(i.desc.join("\n")), styles: { fontStyle: "italic", fontSize: 7.5 } }, "", "", "", "", "", "", ""]));
  });
  if (extras.length && v.items.length > 1) body.push(row(["", "", "", "", "", "", "", "", { content: amt(itemsTotal), styles: { lineWidth: { top: 0.2, left: 0.2, right: 0.2 } } }]));
  if (extras.length) body.push(row(["", "", "", "", "", "", "", "", ""]));
  extras.forEach((l) => body.push(row(["", { content: plain(l.name), styles: { ...BI, halign: "right" } }, "", "", "", "", "", "",
    { content: (Math.sign(l.amount) === Math.sign(sign) ? "" : "(-)") + amt(l.amount), styles: B }])));
  body.push(row(["", "", "", "", "", "", "", "", ""]));
  const edge = { lineWidth: { top: 0.2, bottom: 0.2, left: 0.2, right: 0.2 } };
  body.push(row([{ content: "", styles: edge }, { content: "Total", styles: { ...edge, halign: "right" } }, { content: "", styles: edge },
    { content: units.size === 1 && totalQty ? qty(totalQty) + " " + [...units][0] : "", styles: { ...edge, ...B } }, { content: "", styles: edge }, { content: "", styles: edge },
    { content: "", styles: edge }, { content: "", styles: edge }, { content: "Rs. " + amt(grand), styles: { ...edge, ...B, fontSize: 9.5 } }]));
  const head = row(["Sl\nNo.", "Description of Goods", "HSN/SAC", "Quantity", "Rate\n(Incl. of Tax)", "Rate", "per", "Disc. %", "Amount"]);
  const widths = row([8, undefined, 18, 18, 18, 17, 10, 12, 25]) as (number | undefined)[];
  const right = new Set(row([0, 0, 0, 1, 1, 1, 0, 1, 1]).map((r, i) => (r ? i : -1)));
  autoTable(doc, {
    startY: y, theme: "plain", margin: { left: L, right: 10 }, head: [head], body,
    styles: { fontSize: 8, cellPadding: { top: 0.9, bottom: 0.9, left: 1.2, right: 1.2 }, lineColor: [0, 0, 0], lineWidth: { left: 0.2, right: 0.2 }, textColor: [0, 0, 0], valign: "top" },
    headStyles: { fontStyle: "normal", halign: "center", fontSize: 7.5, lineWidth: 0.2 },
    columnStyles: Object.fromEntries(widths.map((w, i) => [i, { ...(w ? { cellWidth: w } : {}), halign: right.has(i) ? "right" : i === 0 ? "center" : "left" }])),
    didParseCell: (d: { section: string; cell: { styles: { halign: string } } }) => { if (d.section === "head") d.cell.styles.halign = "center"; },
  });
  y = doc.lastAutoTable?.finalY || y;
  const room = (h: number) => { if (y + h > PH - 12) { doc.addPage(); y = 12; } };

  // amount in words
  room(11);
  rect(doc, { x: L, y, w: CW, h: 10 });
  text(doc, "Amount Chargeable (in words)", L + 1.2, y + 3.4, { size: 7 });
  text(doc, "E. & O.E", R - 1.2, y + 3.4, { size: 7, italic: true, align: "right" });
  text(doc, amountInWords(Math.round(grand * 100) / 100).replace(/^Rupees/, "INR"), L + 1.2, y + 7.8, { bold: true, size: 9, maxW: CW - 3 });
  y += 10;

  // HSN-wise tax table
  const taxes = extras.filter((l) => /gst|cess|tax/i.test(l.name));
  let tt = 0;
  if (taxes.length && v.items.some((i) => i.gst)) {
    const igst = taxes.some((l) => /igst/i.test(l.name));
    const by = new Map<string, { taxable: number; rate: number }>();
    v.items.forEach((i) => { const k = (i.hsn || "-") + "|" + (i.gst || 0); const e = by.get(k) || { taxable: 0, rate: i.gst || 0 }; e.taxable += i.amount; by.set(k, e); });
    // IGST rounded once; CGST and SGST each rounded, as Tally does
    const taxOf = (e: { taxable: number; rate: number }) => (igst ? Math.round(e.taxable * e.rate) / 100 : 2 * Math.round(e.taxable * e.rate / 2) / 100);
    const rows: unknown[][] = [...by.entries()].map(([k, e]) => {
      const tax = taxOf(e);
      return igst ? [k.split("|")[0], amt(e.taxable), pct(e.rate), amt(tax), amt(tax)]
        : [k.split("|")[0], amt(e.taxable), pct(e.rate / 2), amt(tax / 2), pct(e.rate / 2), amt(tax / 2), amt(tax)];
    });
    tt = Math.round([...by.values()].reduce((t, e) => t + taxOf(e), 0) * 100) / 100;
    const tv = [...by.values()].reduce((t, e) => t + e.taxable, 0);
    const b = (t: string, h = "right") => ({ content: t, styles: { fontStyle: "bold", halign: h } });
    rows.push(igst ? [b("Total", "right"), b(amt(tv)), "", b(amt(tt)), b(amt(tt))] : [b("Total", "right"), b(amt(tv)), "", b(amt(tt / 2)), "", b(amt(tt / 2)), b(amt(tt))]);
    const span = (t: string, colSpan: number) => ({ content: t, colSpan, styles: { halign: "center" } });
    const tall = (t: string) => ({ content: t, rowSpan: 2, styles: { halign: "center", valign: "middle" } });
    room(8 + rows.length * 5);
    autoTable(doc, {
      startY: y, theme: "grid", margin: { left: L, right: 10 },
      head: igst ? [[tall("HSN/SAC"), tall("Taxable\nValue"), span("IGST", 2), tall("Total\nTax Amount")], ["Rate", "Amount"]]
        : [[tall("HSN/SAC"), tall("Taxable\nValue"), span("CGST", 2), span("SGST/UTGST", 2), tall("Total\nTax Amount")], ["Rate", "Amount", "Rate", "Amount"]],
      body: rows,
      styles: { fontSize: 7.5, cellPadding: 1, lineColor: [0, 0, 0], lineWidth: 0.2, textColor: [0, 0, 0], halign: "right" },
      headStyles: { fillColor: [255, 255, 255], fontStyle: "normal", halign: "center", fontSize: 7 },
      columnStyles: { 0: { halign: "left", cellWidth: 52 } },
    });
    y = doc.lastAutoTable?.finalY || y;
  }

  // tax in words, PAN, remarks
  const lines: [string, string][] = [];
  if (tt) lines.push(["Tax Amount (in words) :", amountInWords(Math.round(tt * 100) / 100).replace(/^Rupees/, "INR")]);
  if (panOf(v.cmpGstin)) lines.push(["Company's PAN", ": " + panOf(v.cmpGstin)]);
  if (v.narration) lines.push(["Remarks :", plain(v.narration)]);
  if (lines.length) {
    const h = lines.length * 4.6 + 2;
    room(h);
    doc.setDrawColor(0); doc.setLineWidth(0.2); doc.line(L, y, L, y + h); doc.line(R, y, R, y + h);
    let yy = y + 4;
    for (const [k, val] of lines) { text(doc, k, L + 1.2, yy, { size: 8 }); text(doc, val, L + 34, yy, { bold: true, size: 8.5, maxW: CW - 36 }); yy += 4.6; }
    y += h;
  }

  // declaration on the left; bank details and the signatory on the right
  const half = CW / 2;
  const decl = plain(p.declaration || "We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.");
  doc.setFontSize(7.5);
  const declLines = (decl.split("\n").flatMap((l) => doc.splitTextToSize(l, half - 3) as string[]));
  const bank = s.bankList.find((b) => p.bank && b.accountNo === p.bank);
  const bankRows: [string, string][] = bank ? [["A/c Holder's Name", holderName(name)], ["Bank Name", plain(bank.label || "")], ["A/c No.", bank.accountNo],
    ["Branch & IFS Code", [bank.bankBranch, bank.ifsc].filter(Boolean).join(" & ")]] : [];
  const h = Math.max(8 + declLines.length * 3.2, (bank ? 6 + bankRows.length * 3.6 : 0) + 17);
  room(h);
  doc.setDrawColor(0); doc.setLineWidth(0.2); doc.line(L, y, L, y + h); doc.line(R, y, R, y + h); doc.line(L, y + h, R, y + h);
  text(doc, "Declaration", L + 1.2, y + 4, { size: 7.5 });
  doc.line(L + 1.2, y + 4.8, L + 1.2 + doc.getTextWidth("Declaration"), y + 4.8);
  doc.setFont("helvetica", "normal"); doc.setFontSize(7.5); doc.text(declLines, L + 1.2, y + 8.2);
  let yb = y + 4;
  if (bank) {
    text(doc, "Company's Bank Details", L + half + 1.2, yb, { size: 7.5 }); yb += 3.6;
    for (const [k, val] of bankRows) { text(doc, k, L + half + 1.2, yb, { size: 7.5 }); text(doc, ": " + val, L + half + 27, yb, { bold: true, size: 7.5, maxW: half - 28 }); yb += 3.6; }
  }
  const sy = y + h - 15;
  doc.line(L + half, sy, R, sy); doc.line(L + half, sy, L + half, y + h);
  text(doc, "for " + name, R - 1.5, sy + 4, { size: 8, bold: true, align: "right" });
  text(doc, "Authorised Signatory", R - 1.5, y + h - 2, { size: 7.5, align: "right" });
  y += h;
  if (p.jurisdiction) text(doc, "SUBJECT TO " + plain(p.jurisdiction).toUpperCase() + " JURISDICTION", W / 2, y + 4.5, { size: 7.5, align: "center" });
  text(doc, "This is a Computer Generated " + (/credit|debit/i.test(v.type) ? "Document" : "Invoice"), W / 2, y + (p.jurisdiction ? 9 : 5), { size: 7.5, align: "center" });
  return doc.output("blob");
}

// ------------------------------------------------------------------ accounting voucher

export async function accountingVoucherPdf(s: Settings, v: VoucherDetail, o: PrintOpts = {}) {
  const { jsPDF, autoTable } = await lib();
  const doc = new jsPDF({ unit: "mm", format: "a5", orientation: "landscape" }) as Doc;
  const W = doc.internal.pageSize.getWidth(), L = 10, R = W - 10;
  let y = 11;
  text(doc, printName(s, o.account), W / 2, y, { bold: true, size: 11, align: "center" }); y += 4;
  for (const l of letterLines(s, o.account).slice(0, 3)) { text(doc, l, W / 2, y, { size: 7.5, align: "center" }); y += 3.4; }
  if (v.cmpGstin) { text(doc, "GSTIN/UIN: " + v.cmpGstin, W / 2, y, { size: 7.5, align: "center" }); y += 3.4; }
  y += 2;
  text(doc, voucherTitle(v), W / 2, y, { bold: true, size: 10.5, align: "center" }); y += 6;
  text(doc, "No. : " + v.number, L, y, { size: 8.5 }); text(doc, "Dated : " + tdate(v.date), R, y, { size: 8.5, align: "right" }); y += 2;

  const two = /receipt|payment|contra/i.test(v.type) || v.summary;
  const party = v.ledgers.find((l) => l.party) || v.ledgers[0];
  const body: unknown[][] = [];
  let total = 0;
  if (two && party) {
    // Account: the party (with bills); Through: the cash / bank ledger(s)
    const acct = v.ledgers.filter((l) => Math.sign(l.amount) === Math.sign(party.amount));
    const through = v.ledgers.filter((l) => Math.sign(l.amount) !== Math.sign(party.amount));
    acct.forEach((l, i) => {
      body.push([{ content: (i === 0 ? "Account :\n" : "") + plain(l.name), styles: { fontStyle: "bold" } }, amt(l.amount)]);
      (l.bills || []).forEach((b) => body.push([{ content: "      " + b.type + "  " + plain(b.name) + "    " + amt(b.amount) + (b.amount < 0 ? " Dr" : " Cr"), styles: { fontSize: 7.5, textColor: [70, 70, 70] } }, ""]));
      total += Math.abs(l.amount);
    });
    through.forEach((l, i) => {
      body.push([{ content: (i === 0 ? "Through :\n" : "") + plain(l.name), styles: { fontStyle: "bold" } }, ""]);
      (l.bank || []).forEach((b) => body.push([{ content: "      " + [b.type, b.number ? "No. " + b.number : "", tdate(b.date), b.bank].filter(Boolean).join("   "), styles: { fontSize: 7.5, textColor: [70, 70, 70] } }, ""]));
    });
  } else {
    v.ledgers.forEach((l) => body.push([{ content: plain(l.name) + (l.amount < 0 ? "  Dr" : "  Cr"), styles: { fontStyle: "bold" } }, l.amount < 0 ? amt(l.amount) : "", l.amount > 0 ? amt(l.amount) : ""]));
    total = v.ledgers.filter((l) => l.amount < 0).reduce((t, l) => t + Math.abs(l.amount), 0);
  }
  if (v.narration) body.push([{ content: "On Account of :\n" + plain(v.narration), styles: { fontSize: 8 } }, ...(two ? [""] : ["", ""])]);
  body.push([{ content: "Amount (in words) :\n" + amountInWords(Math.round(total * 100) / 100).replace(/^Rupees/, "INR"), styles: { fontSize: 8 } }, ...(two ? [""] : ["", ""])]);
  const foot = two ? [["", "Rs. " + amt(total)]] : [["", "Rs. " + amt(total), "Rs. " + amt(total)]];
  autoTable(doc, {
    startY: y + 2, theme: "plain", margin: { left: L, right: 10 },
    head: [two ? ["Particulars", "Amount"] : ["Particulars", "Debit", "Credit"]], body, foot,
    styles: { fontSize: 8.5, cellPadding: 1.5, textColor: [0, 0, 0] },
    headStyles: { fontStyle: "bold", lineWidth: { top: 0.3, bottom: 0.3 }, lineColor: [0, 0, 0] },
    footStyles: { fontStyle: "bold", lineWidth: { top: 0.3, bottom: 0.3 }, lineColor: [0, 0, 0], halign: "right" },
    columnStyles: two ? { 1: { halign: "right", cellWidth: 35 } } : { 1: { halign: "right", cellWidth: 32 }, 2: { halign: "right", cellWidth: 32 } },
    didParseCell: (d: { section: string; column: { index: number }; cell: { styles: { halign: string } } }) => { if (d.section === "head" && d.column.index >= 1) d.cell.styles.halign = "right"; },
  });
  y = (doc.lastAutoTable?.finalY || y) + 16;
  if (/receipt|payment/i.test(v.type)) text(doc, /receipt/i.test(v.type) ? "Receiver's Signature :" : "Receiver's Signature :", L, y, { size: 8 });
  text(doc, "Authorised Signatory", R, y, { size: 8, align: "right" });
  if (v.summary) text(doc, "Summary from the synced Tally data. Open on the Tally PC (Windows app) for the full voucher.", W / 2, doc.internal.pageSize.getHeight() - 6, { size: 6.5, align: "center", color: 110 });
  return doc.output("blob");
}

export const voucherPdf = (s: Settings, v: VoucherDetail, o: PrintOpts = {}) => (isInvoice(v) ? invoicePdf(s, v, o) : accountingVoucherPdf(s, v, o));

// ------------------------------------------------------------------ ledger account

export interface PendingBill { n: string; d: string; due?: string; a: number; od?: number }
const daysSince = (iso: string) => (iso ? Math.max(0, Math.floor((Date.now() - new Date(iso + "T00:00:00").getTime()) / 86400e3)) : 0);
const drcrAmt = (n: number) => (Math.abs(n) < 0.005 ? "Nil" : amt(n) + (n > 0 ? " Dr" : " Cr"));

// Tally's Ledger Account print: "Printed on" at the top, the company and party
// centred, then Date | Particulars (To / By and the other ledger in bold) |
// Vch Type | Vch No. | Debit | Credit, the totals, the closing balance on the side
// that balances it, and equal grand totals. One section per company; with bills,
// each company's pending bills follow, and a summary of every company closes it.
// If it runs past one page, each company starts on its own page.
export async function tallyLedgerPdf(s: Settings, customer: { name: string; mobile?: string }, from: string, to: string, parts: LedgerPart[],
  opts: { bills?: Partial<Record<string, PendingBill[]>> } = {}) {
  const { jsPDF, autoTable } = await lib();
  const now = new Date();
  const printed = "Printed on " + tdate(todayISO()) + " at " + now.toTimeString().slice(0, 5);
  const draw = (split: boolean) => {
    const doc = new jsPDF({ unit: "mm", format: "a4" }) as Doc;
    const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), L = 12, R = W - 12;
    // the heading is the company whose ledger this is; one page with several
    // companies keeps the business name, each section titled by its company
    const head = (p?: LedgerPart) => {
      text(doc, printed, R, 9, { size: 7, italic: true, align: "right" });
      let y = 14;
      text(doc, printName(s, p?.account, p?.label), W / 2, y, { bold: true, size: 11, align: "center" }); y += 4.3;
      for (const l of letterLines(s, p?.account).slice(0, 4)) { text(doc, l, W / 2, y, { size: 8, align: "center" }); y += 3.5; }
      y += 3.5;
      text(doc, plain(customer.name), W / 2, y, { bold: true, size: 10.5, align: "center" }); y += 4.2;
      text(doc, "Ledger Account", W / 2, y, { size: 8.5, align: "center" }); y += 3.8;
      if (customer.mobile) { text(doc, "Mobile : " + customer.mobile, W / 2, y, { size: 8, align: "center" }); y += 3.8; }
      text(doc, tdate(from) + " to " + tdate(to), W / 2, y + 0.6, { size: 8.5, align: "center" });
      return y + 3;
    };
    let y = head(split || parts.length === 1 ? parts[0] : undefined);
    parts.forEach((p, idx) => {
      if (idx > 0 && split) { doc.addPage(); y = head(p); }
      if (parts.length > 1 && !split) { y += 4.5; text(doc, p.label, L, y, { bold: true, size: 9.5 }); }
      const dr = p.rows.reduce((t, r) => t + r.dr, 0) + (p.opening > 0 ? p.opening : 0);
      const cr = p.rows.reduce((t, r) => t + r.cr, 0) + (p.opening < 0 ? -p.opening : 0);
      // particulars: "To" / "By" in plain text and the ledger name in bold (drawn in didDrawCell)
      const part = (side: string, name: string) => ({ content: side + " " + name, side, name });
      const body: unknown[][] = [
        ...(Math.abs(p.opening) > 0.004 ? [[tdate(from), part(p.opening > 0 ? "To" : "By", "Opening Balance"), "", "", p.opening > 0 ? amt(p.opening) : "", p.opening < 0 ? amt(p.opening) : ""]] : []),
        ...p.rows.map((r) => [tdate(r.d), part(r.dr ? "To" : "By", plain(r.via || r.t || "")), plain(r.t || ""), plain(r.n || ""), r.dr ? amt(r.dr) : "", r.cr ? amt(r.cr) : ""]),
      ];
      const line = { lineWidth: { top: 0.2 }, lineColor: [0, 0, 0] };
      const both = { lineWidth: { top: 0.2, bottom: 0.2 }, lineColor: [0, 0, 0] };
      const closing = Math.abs(p.closing) > 0.004;
      const big = Math.max(dr, cr);
      const foot: unknown[][] = [
        ["", "", "", "", { content: amt(dr), styles: line }, { content: amt(cr), styles: line }],
        ...(closing ? [["", part(p.closing > 0 ? "By" : "To", "Closing Balance"), "", "", p.closing < 0 ? amt(p.closing) : "", p.closing > 0 ? amt(p.closing) : ""]] : []),
        ["", "", "", "", { content: amt(big), styles: both }, { content: amt(big), styles: both }],
      ];
      autoTable(doc, {
        startY: y + 2, theme: "plain", margin: { left: L, right: 12 }, showFoot: "lastPage",
        head: [["Date", "Particulars", "Vch Type", "Vch No.", "Debit", "Credit"]], body, foot,
        styles: { fontSize: 8.5, cellPadding: { top: 1, bottom: 1, left: 1.3, right: 1.3 }, textColor: [0, 0, 0], valign: "top" },
        headStyles: { fontStyle: "bold", lineWidth: { top: 0.3, bottom: 0.3 }, lineColor: [0, 0, 0] },
        footStyles: { fontStyle: "normal", halign: "right", fillColor: [255, 255, 255] },
        alternateRowStyles: { fillColor: [242, 242, 242] },
        columnStyles: { 0: { cellWidth: 18 }, 2: { cellWidth: 26 }, 3: { cellWidth: 24 }, 4: { cellWidth: 26, halign: "right" }, 5: { cellWidth: 26, halign: "right" } },
        didParseCell: (d: { section: string; column: { index: number }; cell: { raw: unknown; text: string[]; width: number; styles: { halign: string; cellWidth: unknown } } }) => {
          if (d.section === "head" && d.column.index >= 4) d.cell.styles.halign = "right";
          if (d.column.index === 1 && d.section !== "head") d.cell.styles.halign = "left";
          // the text is drawn by hand below; blank lines keep the row height right
          if (d.column.index === 1 && (d.cell.raw as { side?: string })?.side) d.cell.text = d.cell.text.map(() => "");
        },
        didDrawCell: (d: { column: { index: number }; cell: { raw: unknown; x: number; y: number; width: number; padding: (s: string) => number } }) => {
          const raw = d.cell.raw as { side?: string; name?: string };
          if (d.column.index !== 1 || !raw?.side) return;
          const x0 = d.cell.x + d.cell.padding("left"), y0 = d.cell.y + d.cell.padding("top") + 2.9;
          doc.setTextColor(0); doc.setFontSize(8.5);
          doc.setFont("helvetica", "normal"); doc.text(raw.side, x0, y0);
          const off = doc.getTextWidth(raw.side) + 1.3;
          doc.setFont("helvetica", "bold");
          const lines = doc.splitTextToSize(raw.name || "", d.cell.width - d.cell.padding("left") - d.cell.padding("right") - off) as string[];
          doc.text(lines, x0 + off, y0);
        },
      });
      y = doc.lastAutoTable?.finalY || y;
      // pending bills of this company, oldest first, with their age
      const bills = opts.bills?.[p.id] ?? opts.bills?.[p.account];
      if (bills) {
        y += 5;
        if (y > H - 30) { doc.addPage(); y = 14; }
        text(doc, "Pending bills - " + p.label, L, y, { bold: true, size: 9 });
        const total = bills.reduce((t, b) => t + b.a, 0);
        autoTable(doc, {
          startY: y + 1.5, theme: "grid", margin: { left: L, right: 12 },
          head: [["Bill Date", "Bill No.", "Due on", "Days", "Overdue by", "Pending Amount"]],
          body: bills.length ? bills.map((b) => [tdate(b.d), plain(b.n), tdate(b.due), String(daysSince(b.d)), b.od ? b.od + " days" : "-", amt(b.a) + " Dr"])
            : [[{ content: "No pending bills", colSpan: 6, styles: { halign: "center", textColor: [110, 110, 110] } }]],
          foot: bills.length ? [["", "", "", "", "Total", amt(total) + " Dr"]] : undefined,
          styles: { fontSize: 8, cellPadding: 1.2, lineColor: [180, 180, 180], lineWidth: 0.15, textColor: [0, 0, 0] },
          headStyles: { fillColor: [245, 245, 245], fontStyle: "bold" },
          footStyles: { fillColor: [255, 255, 255], fontStyle: "bold", halign: "right" },
          columnStyles: { 3: { halign: "right" }, 4: { halign: "right" }, 5: { halign: "right" } },
        });
        y = doc.lastAutoTable?.finalY || y;
      }
      if (!split && y > H - 30 && idx < parts.length - 1) { doc.addPage(); y = 14; }
    });
    // summary: each company's closing balance and the grand total
    const total = parts.reduce((t, p) => t + p.closing, 0);
    // exactly what's drawn below: title (7.5), a row per company (6 each), the
    // grand-total rule and row (7), and room under the last line (5)
    const boxH = 7.5 + parts.length * 6 + (parts.length > 1 ? 7 : 0) + 5;
    y += 7;
    if (y + boxH > H - 12) { doc.addPage(); y = 16; }
    doc.setFillColor(238, 242, 255); doc.setDrawColor(67, 56, 202); doc.setLineWidth(0.4);
    doc.roundedRect(L, y, R - L, boxH, 2, 2, "FD");
    let yy = y + 6.5;
    text(doc, "Balance summary", L + 4, yy, { bold: true, size: 9, color: 60 }); yy += 1;
    parts.forEach((p) => {
      yy += 6;
      text(doc, p.label + " - Closing Balance", L + 4, yy, { size: 9.5 });
      text(doc, drcrAmt(p.closing), R - 4, yy, { bold: true, size: 10, align: "right" });
    });
    if (parts.length > 1) {
      yy += 2; doc.setDrawColor(67, 56, 202); doc.setLineWidth(0.3); doc.line(L + 4, yy, R - 4, yy); yy += 5;
      text(doc, "Grand Total (" + (parts.length > 2 ? "all" : "both") + " companies)", L + 4, yy, { bold: true, size: 11 });
      text(doc, drcrAmt(total), R - 4, yy, { bold: true, size: 12, align: "right" });
    }
    const pages = doc.getNumberOfPages();
    for (let i = 1; i <= pages; i++) { doc.setPage(i); text(doc, "Page " + i + (pages > 1 ? " of " + pages : ""), R, H - 7, { size: 7, align: "right", color: 110 }); }
    return doc;
  };
  let doc = draw(false);
  if (doc.getNumberOfPages() > 1 && parts.length > 1) doc = draw(true);
  return doc.output("blob");
}
