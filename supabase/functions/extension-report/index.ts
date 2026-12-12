// 2026-12-12 ユーザー指示：拡張機能「Amazon 商品リスト登録」が、どのPCで・どの版で動いているかを受け取る（ログイン不要）。
// 拡張機能は起動時・版が変わったとき・1時間ごとに送る。管理アプリのログインが分かれば x-user-token に付けてくる（任意）。
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "apikey, authorization, content-type, x-user-token",
  "Cache-Control": "no-store",
  "Content-Type": "application/json; charset=utf-8",
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: CORS });
const text = (value: unknown, max: number) => typeof value === "string" ? value.slice(0, max) : null;

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (request.method !== "POST") return reply({ error: "POSTだけです" }, 405);
  const raw = await request.text();
  if (raw.length > 2000) return reply({ error: "大きすぎます" }, 413);
  let body: Record<string, unknown>;
  try { body = JSON.parse(raw); } catch { return reply({ error: "形が違います" }, 400); }
  const installId = String(body.installId ?? "");
  const version = String(body.version ?? "");
  if (!UUID.test(installId) || body.extension !== "amazon-catalog" || !/^\d+(\.\d+){0,3}$/.test(version) || version.length > 20) {
    return reply({ error: "形が違います" }, 400);
  }
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  let userId: string | null = null;
  const token = request.headers.get("x-user-token");
  if (token && token.length < 4000) {
    const { data } = await admin.auth.getUser(token);
    userId = data?.user?.id ?? null;
  }
  const { error } = await admin.schema("app").rpc("report_extension_install", {
    p_install_id: installId, p_extension: "amazon-catalog", p_version: version,
    p_update_result: text(body.result, 120), p_update_files: text(body.files, 120), p_platform: text(body.platform, 40), p_user_id: userId,
  });
  if (error) return reply({ error: "記録できませんでした" }, 400);
  return reply({ ok: true });
});
