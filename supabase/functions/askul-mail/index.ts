// 2026-12-29 ユーザー指示：アスクルの購入を、アスクルのサイトにログインせずにメールから経費へ入れる。
// kooo のGmailの Google Apps Script（tools/gmail-askul/Code.gs）が、アスクルのメールを見つけるたびにここへ送る。
// 合言葉（x-askul-mail-token）は、同じGmailで動いているカード請求メールの取り込みと同じ vault の card_bill_ingest_token。
// 確かめるのはDB関数。ここでは合言葉を見ずに何も返さない・書かない。
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { authenticated, expenseRows, parseAskulMail, type PendingShipment, storedOrder } from "./parse.ts";

const HEADERS = { "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8" };
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: HEADERS });
const str = (value: unknown, max: number) => typeof value === "string" ? value.slice(0, max) : "";
const MAX = 700_000;

Deno.serve(async (request) => {
  if (request.method !== "POST") return reply({ error: "POSTだけです" }, 405);
  const token = request.headers.get("x-askul-mail-token") ?? "";
  if (!token || token.length > 200) return reply({ error: "合言葉がありません" }, 401);
  if (Number(request.headers.get("content-length") ?? "0") > MAX) return reply({ error: "大きすぎます" }, 413);
  const raw = await request.text();
  if (raw.length > MAX) return reply({ error: "大きすぎます" }, 413);
  let body: Record<string, unknown>;
  try { body = JSON.parse(raw); } catch { return reply({ error: "形が違います" }, 400); }
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } }).schema("app");
  const failed = (error: { code?: string; message?: string }) => {
    if (error.code === "42501") return reply({ error: "合言葉が違います" }, 401);
    console.error("askul-mail", error.code, error.message);
    return reply({ error: "記録できませんでした" }, 500);
  };
  const verified = await db.rpc("askul_mail_seen", { p_token: token, p_run_finished: body.ping === true });
  if (verified.error) return failed(verified.error);

  let kind = "ping";
  if (body.ping !== true) {
    const sourceId = str(body.sourceId, 200);
    const receivedAt = new Date(str(body.receivedAt, 40));
    const subject = str(body.subject, 300);
    if (!sourceId || !subject || Number.isNaN(receivedAt.getTime())) return reply({ error: "形が違います" }, 400);
    if (!authenticated(str(body.auth, 4000))) return reply({ ok: true, authenticated: false });
    const mail = parseAskulMail(subject, str(body.html, 400_000), str(body.body, 60_000), receivedAt);
    kind = mail.kind;
    if (mail.kind === "other") return reply({ ok: true, kind });
    let data: unknown = {};
    if (mail.kind === "order") {
      const people = await db.rpc("askul_mail_people", { p_token: token });
      if (people.error) return failed(people.error);
      data = mail.orders.map((order) => storedOrder(order, people.data.staff, people.data.profiles));
    } else if (mail.kind === "shipment") {
      const { orderKey, noteNo, shippedOn, lines } = mail.shipment;
      data = { order_key: orderKey, note_no: noteNo, shipped_on: shippedOn, lines };
    }
    const recorded = await db.rpc("record_askul_mail", {
      p_token: token, p_source_id: sourceId, p_kind: mail.kind, p_subject: subject, p_received_at: receivedAt.toISOString(), p_data: data,
    });
    if (recorded.error) return failed(recorded.error);
  }

  // 注文と発送がそろったものを経費に入れる。前に失敗したものも、ここで毎回もう一度試す。
  const pending = await db.rpc("pending_askul_shipments", { p_token: token });
  if (pending.error) return failed(pending.error);
  let inserted = 0;
  for (const shipment of (pending.data ?? []) as PendingShipment[]) {
    const made = expenseRows(shipment);
    const done = await db.rpc("import_askul_shipment", {
      p_token: token, p_note_no: shipment.note_no,
      p_rows: "rows" in made ? made.rows : null, p_problem: "problem" in made ? made.problem : null,
    });
    // メールは記録済み。経費に入れるところだけの失敗なら、1時間ごとの呼び出しでもう一度試す。
    if (done.error) console.error("askul-mail import", shipment.note_no, done.error.code, done.error.message);
    else inserted += Number(done.data ?? 0);
  }
  return reply({ ok: true, kind, inserted });
});
