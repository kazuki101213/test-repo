// 2026-12-02 ユーザー指示「この読み込む時間を短くして」（iPhoneでアプリを開いてからダッシュボードの数字が出るまで約3秒）。
// 前回表示した数字をこの端末に残しておき、開いた直後はそれをすぐ見せて、裏で最新に読み直す（メルカリと同じ見せ方）。
// ログイン中の利用者ごとに分け、ログアウトで全部消す。古すぎる（7日超）ものは使わない。認証情報は入れない。
const PREFIX = 'bussan-device-cache:v1:';
export const DEVICE_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60_000;

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;
function storage(): StorageLike | null {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

/** 前回の値。無い・壊れている・形が違う・古すぎる・利用者が違うときは null。
 *  valid で形を確かめる（JSONとして読めても、画面が期待する形とは限らないため。Codex検証の指摘）。 */
export function readDeviceCache<T>(user: string | null | undefined, key: string, valid: (value: unknown) => value is T, now = Date.now(), maxAgeMs = DEVICE_CACHE_MAX_AGE_MS, store = storage()): T | null {
  if (!user || !store) return null;
  try {
    forgetOtherUsers(user, store);
    const raw = store.getItem(PREFIX + user + ':' + key);
    if (!raw) return null;
    const entry = JSON.parse(raw) as { at?: unknown; value?: unknown };
    if (typeof entry.at !== 'number' || now - entry.at > maxAgeMs || now < entry.at - 60_000 || !valid(entry.value)) {
      store.removeItem(PREFIX + user + ':' + key);
      return null;
    }
    return entry.value;
  } catch { return null; }
}

/** 別の利用者が残した値を消す（ログアウトがうまくいかなかった端末で、次の人に前の人の数字を残さない）。 */
function forgetOtherUsers(user: string, store: StorageLike): void {
  const mine = PREFIX + user + ':';
  const keys: string[] = [];
  for (let i = 0; i < store.length; i++) { const key = store.key(i); if (key?.startsWith(PREFIX) && !key.startsWith(mine)) keys.push(key); }
  keys.forEach(key => store.removeItem(key));
}

/** 形の確認に使う小さな部品。 */
export const isPlainObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** 最新の値を残す。端末の容量が足りないときなどは黙って諦める（表示には影響させない）。 */
export function writeDeviceCache(user: string | null | undefined, key: string, value: unknown, now = Date.now(), store = storage()): void {
  if (!user || !store || value === undefined) return;
  try { forgetOtherUsers(user, store); store.setItem(PREFIX + user + ':' + key, JSON.stringify({ at: now, value })); } catch { /* 容量不足など。次回はいつもどおり読み込む */ }
}

/** ログアウトのときに、この仕組みで残した値を全部消す。 */
export function clearDeviceCache(store = storage()): void {
  if (!store) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < store.length; i++) { const key = store.key(i); if (key?.startsWith(PREFIX)) keys.push(key); }
    keys.forEach(key => store.removeItem(key));
  } catch { /* 消せなくても、利用者ごとに分けてあるので他の人には見えない */ }
}
