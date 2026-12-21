import { readResourceSnapshot } from './resourceSync';
import { getSupabase } from './supabase';
import { DELIVERY_STAFF_CODES, staffDisplayName } from './staffNames';

const spareCollator = new Intl.Collator('ja', { numeric: true });
export function sortSpareAccessories(rows: SpareAccessory[], owners: {id: string; code?: string; name: string}[]): SpareAccessory[] {
  const codes = new Map(owners.map(owner => [owner.id, owner.code || '']));
  const ownerKey = (row: SpareAccessory) => {
    const label = staffDisplayName(row.owner_name?.replace(/^\([^)]*\)/, '')).trim();
    const code = (row.owner_staff_id && codes.get(row.owner_staff_id)) || label.split(' ')[0];
    const rank = DELIVERY_STAFF_CODES.findIndex(value => value === code);
    return {rank: rank < 0 ? (label ? DELIVERY_STAFF_CODES.length : DELIVERY_STAFF_CODES.length + 1) : rank, label};
  };
  return [...rows].sort((a, b) => {
    const x = ownerKey(a), y = ownerKey(b);
    return x.rank - y.rank
      || (x.rank >= DELIVERY_STAFF_CODES.length ? spareCollator.compare(x.label, y.label) : 0)
      || Number(!a.manufacturer?.trim()) - Number(!b.manufacturer?.trim())
      || spareCollator.compare(a.manufacturer?.trim() || '', b.manufacturer?.trim() || '');
  });
}

/** Keep serials and suffixes; hide the legacy accessory word in usage records. */
// 利用記録は、付けてきた商品の通番号を「2444→2472」のように順につなぐ（2026-11-26 ユーザー指定）。
export function usageRecordText(value: string | null | undefined): string | null {
  // 2026-12-21 全角で打った通番号（１８９４ａａ）も半角にそろえる。
  return (value ?? '').replace(/[０-９Ａ-Ｚａ-ｚ]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0)).replace(/リモコン/g, '').split(/\s*(?:→|\/|／|,|，|、)\s*/).map(part => part.trim()).filter(Boolean).join('→') || null;
}

/** 利用記録の最後の通番号（いちばん新しく付けていた商品）。 */
export function lastUsageSerial(value: string | null | undefined): string | null {
  const parts = usageRecordText(value)?.split('→') ?? [];
  return parts[parts.length - 1] ?? null;
}

export interface SpareAccessory {
  id: string;
  source_sheet_row: number | null;
  source_sku: string | null;
  owner_staff_id: string | null;
  owner_name: string | null;
  purchaser_id?: string | null;
  purchased_at: string | null;
  title: string;
  manufacturer: string | null;
  model_no: string | null;
  asin: string | null;
  cost_amount: number;
  marketplace: string | null;
  purchase_account_id?: string | null;
  purchase_account_label?: string | null;
  marketplace_item_id: string | null;
  tracking_no: string | null;
  usage_note: string | null;
  linked_item_id: string | null;
  used_for_item_id: string | null;
}

export async function fetchSpareAccessories(ownerStaffId?: string): Promise<SpareAccessory[]> {
  const rows = [...await readResourceSnapshot<SpareAccessory & {_owner_code?:string}>('spares', {owner:ownerStaffId??''})];
  const owners = rows.flatMap(row=>row.owner_staff_id?[{id:row.owner_staff_id,code:row._owner_code,name:row.owner_name??''}]:[]);
  // Preserve the previous stable tie order within owner/manufacturer groups.
  rows.sort((a,b)=>(b.source_sheet_row??Infinity)-(a.source_sheet_row??Infinity)||a.id.localeCompare(b.id));
  return sortSpareAccessories(rows.map(row=>({...row,usage_note:usageRecordText(row.usage_note)})),owners);
}

export async function deleteSpareAccessory(id: string): Promise<void> {
  const { data, error } = await getSupabase().from('spare_accessories').delete()
    .eq('id', id).is('used_for_item_id', null)
    .select('id').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('この予備は削除できません。すでに使用・割当済みか、削除権限がありません。');
}

/** Delete only selected, unused spares under the caller's existing RLS permissions. */
export async function deleteSpareAccessories(ids: string[]): Promise<string[]> {
  const unique = [...new Set(ids)];
  if (!unique.length) return [];
  if (unique.length > 1000) throw new Error('一度に削除できる予備は1000件までです。');
  const { data, error } = await getSupabase().from('spare_accessories').delete()
    .in('id', unique).is('used_for_item_id', null).select('id');
  if (error) throw error;
  return (data ?? []).map(row => row.id);
}

export function spareState(spare: SpareAccessory): string {
  if (spare.used_for_item_id) return '使用済';
  if (spare.usage_note) return '使用記録あり';
  return '予備';
}
