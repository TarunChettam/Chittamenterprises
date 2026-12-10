// Asking the Tally PC from a phone or another browser.
//
// Only the PC with Tally (running the Windows app) can read Tally. A phone writes
// a request to tallyRequests/<id>; the Windows app on the Tally PC, signed in and
// listening, reads that one thing from Tally (a light request) and writes the
// answer to tallyAnswers/<same id>. Both are encrypted like every other record.
// Only a successful answer is written, so a PC that can't reach Tally stays quiet
// and the first PC that can answers. Nothing is ever deleted: the requests and
// answers stay as the log of what was asked, by whom and when.
import * as relay from "./relay";
import { currentUser, serverTime } from "./relay";
import { openDoc, sealDoc } from "./crypto";
import { listenDoc } from "./data";
import { desktopRequest, inDesktopApp } from "./desktop";

export type TallyAsk = { kind: "voucher"; account: string; id: string; date: string };
interface Answer { answer?: unknown; company?: string }

// the phone's side: ask, then wait for the Tally PC's answer
export function askTallyPc<T>(ask: TallyAsk, waitMs = 45000): Promise<T> {
  const user = currentUser();
  if (!user) return Promise.reject(new Error("Sign in first."));
  const id = relay.newId("tallyRequests");
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const finish = (fn: () => void) => { if (done) return; done = true; stop(); clearTimeout(timer); fn(); };
    const stop = listenDoc<Answer>("tallyAnswers", id, (a) => { if (a?.answer) finish(() => resolve(a.answer as T)); },
      (e) => finish(() => reject(new Error("Couldn't wait for the Tally PC (" + e.message + ")."))));
    const timer = setTimeout(() => finish(() => reject(new Error("The Tally PC didn't answer. Is it on, with Tally and the Vahikosha Windows app open?"))), waitMs);
    sealDoc("tallyRequests", { ...ask, at: serverTime(), by: user.email || "" })
      .then((d) => relay.write("tallyRequests", id, d))
      .catch((e) => finish(() => reject(new Error("Couldn't send the request (" + (e as Error).message + ")."))));
  });
}

// what the Windows app does for each kind of request
async function handle(ask: TallyAsk): Promise<Answer> {
  if (ask.kind === "voucher" && ask.id) {
    const r = await desktopRequest<{ ok: boolean; error?: string; voucher?: unknown; company?: string }>(
      { type: "tally-voucher", key: ask.account, id: ask.id, date: ask.date, reqId: "cloud-" + ask.id }, "tally-voucher", 30000);
    if (!r.ok || !r.voucher) throw new Error(r.error || "Tally didn't return the voucher.");
    return { answer: r.voucher, company: r.company || "" };
  }
  throw new Error("Unknown request");
}

// the Tally PC's side (only in the Windows app): answer requests made after it started
// listening, one at a time. It doesn't trust this PC's clock to the minute: only
// requests already there at the start, or far older than anyone would wait, are left alone.
export function answerTallyRequests(): () => void {
  if (!inDesktopApp()) return () => {};
  const seen = new Set<string>();
  let queue = Promise.resolve();
  return relay.listenAdded("tallyRequests", "at", new Date(Date.now() - 600000), (d, first) => {
    if (first || seen.has(d.id)) return;
    seen.add(d.id);
    queue = queue.then(async () => {
      try {
        const at = (d.data.at as { toMillis?: () => number } | null)?.toMillis?.() ?? 0;
        if (at && Math.abs(Date.now() - at) > 600000) return;
        const ask = await openDoc<TallyAsk>(d.data, "tallyRequests/" + d.id);
        const a = await handle(ask);
        const user = currentUser();
        if (!user) return;
        await relay.write("tallyAnswers", d.id, await sealDoc("tallyAnswers", { ...a, kind: ask.kind, at: serverTime(), by: user.email || "" }));
      } catch { /* this PC can't answer (no Tally here, or already answered by another PC): stay quiet */ }
    });
  }, () => {});
}
