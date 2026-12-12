// 2026-12-13 ユーザー指示：Amazonの購入者から連絡があったら管理アプリに通知し、管理者のやることに足す。
// Amazonの通知メールが届くGmailの Google Apps Script が、新しいメールを見つけるたびにここへ送る（ログイン不要）。
// 合言葉（x-buyer-message-token）は app.record_buyer_message が vault の値と照らし合わせる。
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { parseBuyerMessage } from "./parse.ts";

const HEADERS = { "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8" };
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: HEADERS });
const str = (value: unknown, max: number) => typeof value === "string" ? value.slice(0, max) : "";

Deno.serve(async (request) => {
  if (request.method !== "POST") return reply({ error: "POSTだけです" }, 405);
  const token = request.headers.get("x-buyer-message-token") ?? "";
  if (!token || token.length > 200) return reply({ error: "合言葉がありません" }, 401);
  if (Number(request.headers.get("content-length") ?? "0") > 60000) return reply({ error: "大きすぎます" }, 413);
  const raw = await request.text();
  if (raw.length > 60000) return reply({ error: "大きすぎます" }, 413);
  let body: Record<string, unknown>;
  try { body = JSON.parse(raw); } catch { return reply({ error: "形が違います" }, 400); }
  const sourceId = str(body.sourceId, 200);
  const receivedAt = new Date(str(body.receivedAt, 40));
  const subject = str(body.subject, 300);
  if (!sourceId || Number.isNaN(receivedAt.getTime()) || !subject) return reply({ error: "形が違います" }, 400);
  const parsed = parseBuyerMessage(subject, str(body.body, 50000));
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { data, error } = await admin.schema("app").rpc("record_buyer_message", {
    p_token: token, p_source_id: sourceId, p_account_label: str(body.account, 40) || null,
    p_buyer_name: parsed.buyerName, p_subject: subject, p_message: parsed.message,
    p_order_id: parsed.orderId, p_asin: parsed.asin, p_received_at: receivedAt.toISOString(),
  });
  if (error) {
    const status = error.code === "42501" ? 401 : 400;
    return reply({ error: status === 401 ? "合言葉が違います" : "記録できませんでした" }, status);
  }
  return reply({ ok: true, created: !!data });
});
