import type { ItemStatus, Marketplace, SalesChannel, ItemCondition, WorkStep, WorkStream } from './types';

export const MARKETPLACES: Marketplace[] = [
  'メルカリ', 'ヤフオク', 'ヤフフリ', 'PayPayフリマ', 'ラクマ', 'ジモティー',
  'オフモール', '2ndストリート', 'トレジャーファクトリー', '楽天', '店舗',
  'Amazon返品', '動作品Amazon返品', 'Amazon', 'Yahoo！ショッピング', 'その他',
];

export const SALES_CHANNELS: SalesChannel[] = [
  'FBA1', 'FBA2', '自己発送1', '自己発送2', 'メルカリ', 'ヤフオク', 'ヤフフリ',
];

export const CONDITIONS: ItemCondition[] = [
  '新品', '再生品', 'ほぼ新品', '非常に良い', '良い', '可', 'ジャンク',
];

// 2026-12-18 ユーザー指示：小物（その他）は選べなくし、Amazonの区分で分ける。
export const WORK_STREAMS: WorkStream[] = ['テレビ', 'ブルーレイ', '付属品', '小型', '標準', '大型', '特大型'];
export const WORK_STREAM_LABELS: Record<WorkStream, string> = { 'テレビ': 'モニター・テレビ', 'ブルーレイ': 'ブルーレイレコーダー', '付属品': '付属品', 'その他': 'その他（旧）', '小型': '小型', '標準': '標準', '大型': '大型', '特大型': '特大型' };

// 2026-12-03 ユーザー指示（管理・納品アプリ共通）：Amazon返送依頼は販売済の下、Amazon補填申請中はその下。
export const STATUSES: ItemStatus[] = ["受取前","検品中","商品登録前","出品中","取引中","販売済","Amazon返送依頼","Amazon補填申請中","返品処理","動作不良"];

export const HELD_STATUSES: ItemStatus[] = ["受取前","検品中","Amazon返送依頼","Amazon補填申請中","商品登録前","動作不良"];


export const STATUS_COLORS: Record<ItemStatus,string> = {
  '受取前': '#cbd5e1',
  '検品中': '#fbbf24',
  'Amazon返送依頼': '#c4b5fd',
  'Amazon補填申請中': '#f9a8d4',
  '商品登録前': '#93c5fd',
  '出品中': '#34d399',
  '取引中': '#7dd3fc',
  '販売済': '#22c55e',
  '返品処理': '#f87171',
  '動作不良': '#fb923c'
};

/** 納品担当者の作業フロー。この順番でアプリに並べる。 */
export const WORK_STEPS: { key: WorkStep; label: string; hint: string }[] = [
  { key: 'inspection', label: '検品', hint: '' },
  { key: 'listing', label: '商品登録・写真登録', hint: '' },
  { key: 'packed', label: '梱包', hint: '' },
  { key: 'shipped', label: '出荷', hint: '' },
];

export const PHOTO_BUCKET = 'item-photos';
