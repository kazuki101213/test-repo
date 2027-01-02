/** DB の enum と 1:1 で対応する型。migration を変えたらここも直す。 */

export type StaffRole = 'admin' | 'purchaser' | 'deliverer';

export type Marketplace =
  | 'メルカリ' | 'ヤフオク' | 'ヤフフリ' | 'PayPayフリマ' | 'ラクマ' | 'ジモティー'
  | 'オフモール' | '2ndストリート' | 'トレジャーファクトリー' | '楽天' | '店舗'
  | 'Amazon返品' | '動作品Amazon返品' | 'Amazon' | 'Yahoo！ショッピング' | 'その他';

export type SalesChannel = 'FBA' | '自己発送' | 'FBA1' | 'FBA2' | '自己発送1' | '自己発送2' | 'メルカリ' | 'ヤフオク' | 'ヤフフリ' | 'その他';

export type ItemCondition =
  | '新品' | '再生品' | 'ほぼ新品' | '非常に良い' | '良い' | '可' | 'ジャンク';

export type ItemStatus = '受取前' | '検品中' | 'Amazon返送依頼' | 'Amazon補填申請中' | '商品登録前' | '出品中' | '取引中' | '販売済' | '返品処理' | '動作不良';

// 2026-12-18：その他（小物）は過去の記録のためだけに残す。今は小型・標準・大型・特大型（Amazonの区分）。
export type WorkStream = 'テレビ' | 'ブルーレイ' | '付属品' | 'その他' | '小型' | '標準' | '大型' | '特大型';

export type TurnoverClass = '高' | '中' | '低';

export type ExpenseCategory = '固定費' | '変動費' | '給与' | '外注費' | '諸経費';

export type WorkStep = 'listing' | 'packed' | 'shipped' | 'inspection';

export interface Staff {
  id: string;
  code: string;
  name: string;
  display_name: string | null;
  role: StaffRole;
  is_company: boolean;
  email: string | null;
  is_active: boolean;
  /** 納品担当者でも入札計算ツールを使える（2026-12-17 吉光）。古いDBでは無いことがある。 */
  can_use_bid_calculator?: boolean;
  /** このアプリの持ち主（長部のアプリは長部、お二人のアプリは本人）。3アプリ化 第3段階（2026-12-17）。古いDBでは無いことがある。 */
  is_owner?: boolean;
  /** 3アプリ化 第4段階：担当者一覧の並び順（空なら出さない）・納品担当者に選べるか・在庫の仕入担当の絞り込みに出すか。 */
  roster_order?: number | null;
  assignable?: boolean;
  inventory_purchaser?: boolean;
}

export interface Product {
  id: string;
  owner_staff_id?: string;
  product_no: number | null;
  asin: string;
  model_no: string | null;
  shipping_category: 'モ' | 'ブ' | '小' | null;
  shipping_category_by_hand?: boolean | null;  // 2027-01-03 サイズ区分を人が選んだか
  bid_kind?: 'ブルーレイ' | 'モニター' | 'それ以外' | null;  // 2027-01-03 入札の区分（DBのトリガーが決める）
  bid_kind_source?: string | null;
  // 2026-12-18：Amazonのサイズ区分（梱包の大きさ・重さから DB が決める）
  amazon_size_tier?: '小型' | '標準' | '大型' | '特大型' | null;
  // 2026-12-18：作業ラインの指定（空ならサイズ区分で決める）
  work_stream?: WorkStream | null;
  shipping_size: string | null;
  /** 通知しない（フリマウォッチの見張りから外す）。2026-12-04 */
  notify_muted?: boolean;
  maker: string | null;
  genre: string | null;
  list_price: number | null;
  payout_estimate: number | null;
  target_cost: number | null;
  /** 利益率（%）。空欄なら決まりの割合。 */
  target_profit_rate: number | null;
  turnover: TurnoverClass | null;
  has_sold_before: boolean;
  monthly_purchase_cap: number | null;
  expected_sales_qty: number | null;
  image_url: string | null;
  keepa_url: string | null;
  amazon_url: string;
  memo: string | null;
  /** 商品リストのメモ（サイズの右の欄。2026-12-07）。memo は昔の取り込みの日付が入っているので別。 */
  note?: string | null;
  is_active: boolean;
  /** 色（任意） */
  color?: string | null;
  /** 付属品・状態（任意） */
  variant_label?: string | null;
  /** 同じ番号の中の枝番（1から） */
  variant_no?: number;
  /** 同じASINで付属品・状態が違う通り */
  product_options?: ProductOption[];
}

/** app.product_options：同じASINで付属品・状態が違う通り（金額は通りごと） */
export interface ProductOption {
  id: string;
  product_id: string;
  variant_no: number;
  label: string;
  /** 2026-11-30 通りごとの色・回転（空なら商品の値） */
  color?: string | null;
  turnover?: string | null;
  list_price: number | null;
  payout_estimate: number | null;
  target_cost: number | null;
  target_profit_rate: number | null;
  /** メモ（2026-12-07） */
  note?: string | null;
  is_active: boolean;
  /** 2026-12-22 通りの品番（商品と同じ並びの通し番号。商品とも通りどうしとも重ならない） */
  product_no?: number | null;
}

/** app.items の書き込み用（SKU は DB 側で採番されるので任意） */
export interface ItemInsert {
  sku?: string;
  lot_seq?: number;
  is_accessory?: boolean;
  status?: ItemStatus;
  /** 仕入れを伴わない行（Amazon返品の再登録など）では空になる */
  purchaser_id?: string | null;
  deliverer_id?: string | null;
  work_stream?: WorkStream | null;
  purchased_at?: string | null;
  title: string;
  cost_amount: number;
  marketplace: Marketplace;
  marketplace_item_id?: string | null;
  marketplace_url?: string | null;
  card_id?: string | null;
  tracking_no?: string | null;
  product_id?: string | null;
  asin?: string | null;
  condition?: ItemCondition | null;
  accessories?: string | null;
  description?: string | null;
  planned_price?: number | null;
  planned_payout?: number | null;
  sales_channel?: SalesChannel | null;
  sales_account_id?: string | null;
  purchase_account_id?: string | null;
  seller_name?: string | null;
  seller_address?: string | null;
  seller_occupation?: string | null;
  seller_age?: number | null;
  memo?: string | null;
  source_purchase_draft_id?: string | null;
}

export interface PurchaseDraft {
  id: string;
  marketplace: Marketplace;
  marketplace_item_id: string;
  marketplace_url: string;
  account_label: string;
  title: string;
  purchased_at: string | null;
  /** 2026-12-29: ヤフオクの落札日。購入日（purchased_at）は支払い日だけで、分からなければ null */
  won_on?: string | null;
  cost_amount: number | null;
  product_id: string | null;
  model_no: string | null;
  product_no: number | null;
  asin: string | null;
  planned_price: number | null;
  planned_payout: number | null;
  /** 2026-12-03: 取引画面のお届け先の住所から決めた納品担当者（決まらなければ null） */
  deliverer_id?: string | null;
  /** 2026-12-19: 仕入れリストで選んだ仕入担当者（空なら在庫登録する人） */
  purchaser_id?: string | null;
  /** 2026-12-09: 仕入れリストのうちに追跡番号の巡回で読んだ番号（在庫・予備に登録するとき引き継ぐ） */
  tracking_no?: string | null;
  // 2026-12-29：写真相違＝説明文では付かないのに、写真にはリモコンが写っている
  remote_status?: 'あり' | 'なし' | '不明' | '写真相違' | null;
  // 2026-12-18：色違い・種類違いを題名の色や写真で選んだ根拠（選べなかった理由）。
  variant_reason?: string | null;
  // 2026-12-18：作業ライン（商品リストのサイズ区分・題名で DB が決める。決まらなければ null）
  work_stream?: WorkStream | null;
  remote_reason?: string | null;
  /** 2026-12-22: 出品ページで読んだ送料の設定（arrival＝着払い。読めていなければ null） */
  shipping_input?: 'arrival' | 'now' | 'later' | null;
  state: 'draft' | 'registered' | 'dismissed';
  registered_item_id: string | null;
  first_seen_at: string;
  last_seen_at: string;
}

/** app.v_items の 1 行 */
export interface ItemView {
  id: string;
  sku: string;
  lot_seq: number;
  is_accessory: boolean;
  status: ItemStatus;
  condition: ItemCondition | null;
  title: string;
  asin: string | null;
  model_no: string | null;
  maker: string | null;
  genre: string | null;
  turnover: TurnoverClass | null;
  purchased_at: string | null;
  cost_amount: number;
  marketplace: Marketplace;
  marketplace_url: string | null;
  card_name: string | null;
  purchaser_name: string | null;
  deliverer_name: string | null;
  work_stream: WorkStream | null;
  deliverer_id: string | null;
  purchaser_id: string | null;
  tracking_no: string | null;
  planned_price: number | null;
  planned_payout: number | null;
  sales_channel: SalesChannel | null;
  product_registered: boolean;
  inspected: boolean;
  photo_uploaded: boolean;
  packed_on: string | null;
  shipped_on: string | null;
  listed_on: string | null;
  sold_on: string | null;
  sold_price: number | null;
  payout_amount: number | null;
  amazon_returned_on: string | null;
  refund_amount: number;
  profit: number;
  days_to_sell: number | null;
  days_in_stock: number | null;
  expected_profit: number | null;
  accessories: string | null;
  memo: string | null;
  updated_at: string;
}

/** app.v_delivery_tasks の 1 行 */
export interface DeliveryTask {
  return_tracking_no?: string | null;
  inventory_group_serial?: string;
  photo_review_approved?: boolean;
  return_request_completed_at?: string | null;
  supplier_contact_requested_at?: string | null;
  workflow_decision?: string | null;
  seller_message_attention?: boolean;
  summary_only?: boolean;
  detail_revision?: string;
  original_marketplace_item_id?: string | null;
  id: string;
  sku: string;
  lot_seq: number;
  is_accessory: boolean;
  status: ItemStatus;
  work_stream: WorkStream | null;
  title: string;
  model_no: string | null;
  asin: string | null;
  condition: ItemCondition | null;
  purchased_at: string | null;
  marketplace: Marketplace;
  marketplace_item_id: string | null;
  marketplace_url: string | null;
  sold_price: number | null;
  payout_amount: number | null;
  tracking_no: string | null;
  accessories: string | null;
  description: string | null;
  description_template: string | null;
  manufacture_year: number | null;
  sales_channel: SalesChannel | null;
  planned_price: number | null;
  deliverer_id: string | null;
  purchaser_name: string | null;
  deliverer_name?: string | null;
  memo?: string | null;
  product_registered: boolean;
  inspected: boolean;
  /** 結び付いた付属品そのものの検品。pending＝まだ、done＝検品済み、null＝対象外（本体・受取前・この決まりの前の商品） */
  accessory_inspection?: 'pending' | 'done' | null;
  photo_uploaded: boolean;
  packed_on: string | null;
  shipped_on: string | null;
  amazon_returned_on: string | null;
  reference_image_url: string | null;
  photo_count: number;
  last_comment_at: string | null;
  has_malfunction_reply?: boolean;
  malfunction_reported: boolean;
  malfunction_comment: string | null;
  has_physical_damage?: boolean;
  malfunction_reported_at: string | null;
  malfunction_resolved_at: string | null;
}

export interface InventoryMarketplaceLabels {
  purchase_account_label?: string | null;
  sales_account_label?: string | null;
  flea_listing_account_label?: string | null;
}

/** Delivery inventory page RPC augments the task view with account labels and the previous use note. */
export type DeliveryInventoryRow = DeliveryTask & InventoryMarketplaceLabels & { accessory_usage_note?: string | null };

export interface DeliveryReturnRequestTask {
  id: string;
  item_id: string;
  sku: string;
  lot_seq: number;
  title: string;
  model_no: string | null;
  asin: string | null;
  deliverer_id: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface ItemComment {
  id: string;
  item_id: string;
  author_id: string;
  body: string;
  created_at: string;
  task_kind?: string | null;
  task_completed_at?: string | null;
  photos?: { id: string; url: string }[];
}

export interface MonthlySummary {
  month: string;
  仕入数: number;
  仕入金額: number;
  平均仕入額: number;
  販売数: number;
  売上: number;
  振込金額: number;
  粗利益: number;
  平均販売額: number;
  平均回転日数: number | null;
  経費: number;
  純利益: number;
}

export interface StockSummary {
  現在庫数: number;
  仕入金額合計: number;
  売上見込み合計: number;
  見込み利益合計: number;
  高回転: number;
  中回転: number;
  低回転: number;
  保有在庫: number;
}

export interface DelivererWorkload {
  作業在庫: number;
  deliverer_id: string;
  deliverer_name: string;
  保有在庫: number;
  平均作業日数: number | null;
}

export interface LedgerRow {
  sku: string;
  取引区分: '買受' | '売却';
  取引年月日: string;
  品目: string;
  特徴: string;
  数量: number;
  代価: number;
  相手方: string;
  相手方住所: string | null;
  相手方職業: string | null;
  相手方年齢: number | null;
  確認方法: string | null;
  取引記録リンク: string | null;
}
