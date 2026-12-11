import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "apikey, content-type",
  "Cache-Control": "no-store, max-age=0",
  "Content-Type": "application/json; charset=utf-8",
};
const BD_MAKERS = ["Panasonic", "SONY", "SHARP", "TOSHIBA", "Panasonic リモコン有", "TOSHIBA リモコン有"];
const MONITOR_MAKERS = ["ASUS", "BenQ", "DELL", "LG"];
const ROTATIONS = new Set(["低", "中", "高", "低回転", "中回転", "高回転"]);
// 2026-11-26 ユーザー指定：商品リストの仕入れ目標金額が8万円以上の商品は在庫2個以上で入札NG。
// 誰でも読める取得先のため金額そのものは出さず、8万円以上かどうかだけを返す。
const HIGH_TARGET_COST = 80000;
// 2026-12-11 ユーザー指示：入札の帯に「販売先がAmazonの在庫／在庫の上限」を出す。
// Amazonの販売先＝FBA・自己発送（1・2を含む）。上限は在庫過多NGの基準（ヤフオク入札ルール）と同じ数：
// ブルーレイ 低5・中7・高10、モニター 低2・中3・高3。仕入れ目標金額8万円以上は回転に関係なく2。
// 今の判定に使う stock（販売先を問わない在庫）は変えない。下の2つは表示用に足すだけ。
const AMAZON_CHANNELS = ["FBA", "FBA1", "FBA2", "自己発送", "自己発送1", "自己発送2"];
const STOCK_LIMITS: Record<"bd" | "monitor", Record<string, number>> = {
  bd: { "低": 5, "中": 7, "高": 10 },
  monitor: { "低": 2, "中": 3, "高": 3 },
};
const HIGH_TARGET_STOCK_LIMIT = 2;
function stockLimit(kind: "bd" | "monitor", rotation: string, highTargetCost: boolean): number | null {
  const base = STOCK_LIMITS[kind][rotation.charAt(0)];
  if (!base) return null;
  return highTargetCost ? Math.min(base, HIGH_TARGET_STOCK_LIMIT) : base;
}

function reply(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: CORS });
}
async function readAll(queryFactory: (start: number, end: number) => PromiseLike<{ data: unknown; error: unknown }>) {
  const rows: Record<string, unknown>[] = [];
  const ids = new Set<string>();
  for (let page = 0; page < 250; page++) {
    const result = await queryFactory(page * 1000, page * 1000 + 999) as {
      data: Record<string, unknown>[] | null;
      error: { message?: string } | null;
    };
    if (result.error || !Array.isArray(result.data)) throw new Error("catalog query failed");
    for (const row of result.data) {
      if (typeof row.id !== "string" || ids.has(row.id)) throw new Error("invalid catalog rows");
      ids.add(row.id);
    }
    rows.push(...result.data);
    if (result.data.length < 1000) return rows;
  }
  throw new Error("catalog limit exceeded");
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "GET") return reply({ error: "Method not allowed" }, 405);

  let stage = "environment";
  try {
    const url = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !serviceKey) throw new Error("service unavailable");
    const db = createClient(url, serviceKey, {
      db: { schema: "app" },
      auth: { persistSession: false, autoRefreshToken: false },
    });

    stage = "products";
    const products = await readAll((start, end) =>
      db.from("products").select("id,product_no,asin,model_no,maker,genre,list_price,turnover,target_cost,owner_staff_id")
        .eq("is_active", true).order("product_no").order("id").range(start, end)
    );
    // 2026-12-05 同じASINを管理者ごとに持てるようになった。入札計算ツール（ヤフオク案件リスト）は長部一輝（AA）の商品を使い、
    // 同じASINのほかの管理者の行は重ねて出さない（AAに無いASINはそのまま出す）。
    const { data: originalOwner, error: ownerError } = await db.from("staff").select("id").eq("code", "AA").maybeSingle();
    if (ownerError || !originalOwner?.id) throw new Error("catalog owner missing");
    const preferred = new Map<string, Record<string, unknown>>();
    for (const product of products) {
      const asin = String(product.asin ?? "").trim();
      if (!asin) continue;
      const current = preferred.get(asin);
      if (!current || (current.owner_staff_id !== originalOwner.id && product.owner_staff_id === originalOwner.id)) preferred.set(asin, product);
    }
    const catalogProducts = products.filter((product) => {
      const asin = String(product.asin ?? "").trim();
      return !asin || preferred.get(asin) === product;
    });
    stage = "inventory";
    const inventory = await readAll((start, end) =>
      db.from("v_bid_catalog_stock").select("id,asin,sku,lot_seq,status,sale_row_count")
        .eq("sale_row_count", 0).neq("status", "返品処理").order("id").range(start, end)
    );

    // 販売先がAmazonの行（付属品の行は除く）。同じ通し番号の本体がAmazon向けなら、その在庫はAmazonの在庫として数える。
    stage = "amazon";
    const amazonRows = await readAll((start, end) =>
      db.from("items").select("id").in("sales_channel", AMAZON_CHANNELS).eq("is_accessory", false)
        .is("sold_on", null).order("id").range(start, end)
    );
    const amazonIds = new Set(amazonRows.map((row) => String(row.id)));

    stage = "aggregate";
    const amazonStockByAsin = new Map<string, Set<string>>();
    const stockByAsin = new Map<string, Set<string>>();
    for (const row of inventory) {
      if (!Number.isInteger(row.sale_row_count) || typeof row.status !== "string") throw new Error("inventory incomplete");
      if (row.sale_row_count !== 0 || row.status === "返品処理") continue;
      const asin = String(row.asin ?? "").trim();
      if (!asin) continue;
      const match = String(row.sku ?? "").match(/^([0-9]+[a-z]*)[-_]/i);
      const serial = match?.[1]?.toLowerCase() ?? (row.lot_seq == null ? "" : String(row.lot_seq));
      if (!serial) throw new Error("inventory serial missing");
      if (!stockByAsin.has(asin)) stockByAsin.set(asin, new Set());
      stockByAsin.get(asin)!.add(serial);
      // 2026-12-11 ユーザー指示：取引中（注文が入った）は Amazon在庫に数えない（商品リストの Amazon在庫と合わせる）。
      if (amazonIds.has(String(row.id)) && row.status !== "取引中") {
        if (!amazonStockByAsin.has(asin)) amazonStockByAsin.set(asin, new Set());
        amazonStockByAsin.get(asin)!.add(serial);
      }
    }

    const asinCounts = new Map<string, number>();
    for (const product of catalogProducts) {
      const asin = String(product.asin ?? "").trim();
      if (asin) asinCounts.set(asin, (asinCounts.get(asin) ?? 0) + 1);
    }

    const catalog: { bd: Record<string, unknown>[]; monitor: Record<string, unknown>[]; issues: string[]; fetchedAt: string } =
      { bd: [], monitor: [], issues: [], fetchedAt: new Date().toISOString() };
    for (const product of catalogProducts) {
      const maker = String(product.maker ?? "").trim();
      const model = String(product.model_no ?? "").trim();
      const asin = String(product.asin ?? "").trim();
      // 2026-11-27 ユーザー指定：LG UBK90（ジャンル「家電＆カメラ」）はモニターではなくブルーレイ分類。
      // モニターのメーカーでも、ジャンルが「家電＆カメラ」ならブルーレイ側に入れる（モニターはパソコン・周辺機器）。
      const genre = String(product.genre ?? "").trim();
      const avGenre = genre === "家電＆カメラ";
      const monitorMakerRaw = MONITOR_MAKERS.find((value) => maker.includes(value));
      const monitorMaker = avGenre ? undefined : monitorMakerRaw;
      const isBd = BD_MAKERS.includes(maker) || (!!monitorMakerRaw && avGenre);
      if (!isBd && !monitorMaker) {
        if (!maker) catalog.issues.push("品番 " + String(product.product_no ?? product.id) + "：メーカーが未設定（分類できません）。");
        continue;
      }
      const errors: string[] = [];
      if (!model) errors.push("型番未設定");
      if (!asin) errors.push("ASIN未設定（在庫照合不可）");
      if ((asinCounts.get(asin) ?? 0) > 1) errors.push("同じASINの商品が複数あります（在庫の対応確認が必要）");
      const price = Number(product.list_price);
      if (product.list_price === null || product.list_price === "" || !Number.isSafeInteger(price) || price <= 0) errors.push("販売想定金額未設定／不正");
      const rotation = String(product.turnover ?? "").trim();
      if (!ROTATIONS.has(rotation)) errors.push("回転未設定／不正");
      const targetCost = Number(product.target_cost);

      const productNo = String(product.product_no ?? product.id);
      const selection = model + " 【品番 " + productNo + "／" + maker + "／" + asin + "】";
      const highTargetCost = product.target_cost != null && Number.isFinite(targetCost) && targetCost >= HIGH_TARGET_COST;
      const item = {
        id: product.id, productNo, asin, model, maker,
        amazonPrice: Number.isFinite(price) ? price : null,
        rotation, stock: stockByAsin.get(asin)?.size ?? 0, errors, selection,
        highTargetCost,
        amazonStock: amazonStockByAsin.get(asin)?.size ?? 0,
      };
      if (errors.length) catalog.issues.push(selection + "：" + errors.join("、"));
      if (isBd) catalog.bd.push({ ...item, stockLimit: stockLimit("bd", rotation, highTargetCost) });
      if (monitorMaker) {
        const extra = maker.replace(monitorMaker, "").trim();
        catalog.monitor.push({
          ...item, maker: monitorMaker, makerFull: maker, stockLimit: stockLimit("monitor", rotation, highTargetCost),
          accessories: extra ? extra.split(/\s+/) : [],
          noStand: maker.includes("スタンドなし") || model.includes("スタンドなし"),
        });
      }
    }
    return reply(catalog);
  } catch (error) {
    console.error("public-bid-catalog failed", stage, error);
    return reply({ error: "商品データを取得できませんでした。時間をおいて再度お試しください。" }, 500);
  }
});
