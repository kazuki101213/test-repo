// 2026-12-23 ユーザー指示：カード会社（セゾン・PayPayカード・アメックス）の請求メールを取り込み、
// ダッシュボード「Amazonペイメント」の着金期限の表に請求額を出す。
// 各Gmailの Google Apps Script（tools/gmail-card-bills/Code.gs）が新しいメールを見つけるたびにここへ送る（ログイン不要）。
// 合言葉（x-card-bill-token）は app.record_card_bill が vault の card_bill_ingest_token と照らし合わせる。
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { authenticated, parseCardBill } from "./parse.ts";

const HEADERS = { "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8" };
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: HEADERS });
const str = (value: unknown, max: number) => typeof value === "string" ? value.slice(0, max) : "";

Deno.serve(async (request) => {
  if (request.method !== "POST") return reply({ error: "POSTだけです" }, 405);
  const token = request.headers.get("x-card-bill-token") ?? "";
  if (!token || token.length > 200) return reply({ error: "合言葉がありません" }, 401);
  if (Number(request.headers.get("content-length") ?? "0") > 60000) return reply({ error: "大きすぎます" }, 413);
  const raw = await request.text();
  if (raw.length > 60000) return reply({ error: "大きすぎます" }, 413);
  let body: Record<string, unknown>;
  try { body = JSON.parse(raw); } catch { return reply({ error: "形が違います" }, 400); }
  const sourceId = str(body.sourceId, 200);
  const receivedAt = new Date(str(body.receivedAt, 40));
  const subject = str(body.subject, 300);
  const from = str(body.from, 300);
  if (!sourceId || Number.isNaN(receivedAt.getTime()) || !subject || !from) return reply({ error: "形が違います" }, 400);
  const bill = parseCardBill(from, subject, str(body.body, 50000));
  // 請求のメールでない・読めない形のときは、何も記録せずに「読めなかった」と返す（Apps Script はもう送らない）
  if (!bill) return reply({ ok: true, parsed: false });
  // 送り主が本物と確かめられないメールは記録しない（Apps Script には知らせて、ログに残させる）
  if (!authenticated(str(body.auth, 4000), bill.cardGroup)) return reply({ ok: true, parsed: false, authenticated: false });
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { data, error } = await admin.schema("app").rpc("record_card_bill", {
    p_token: token, p_source_id: sourceId, p_account_label: str(body.account, 40) || null,
    p_card_group: bill.cardGroup, p_card_name: bill.cardName, p_withdrawal_date: bill.withdrawalDate,
    p_prepare_by: bill.prepareBy, p_amount: bill.amount, p_subject: subject, p_received_at: receivedAt.toISOString(),
  });
  if (error) {
    const status = error.code === "42501" ? 401 : 400;
    return reply({ error: status === 401 ? "合言葉が違います" : "記録できませんでした" }, status);
  }
  return reply({ ok: true, parsed: true, created: !!data, card: bill.cardGroup, date: bill.withdrawalDate });
});
