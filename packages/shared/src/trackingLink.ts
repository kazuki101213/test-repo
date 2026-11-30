import { getSupabase } from './supabase';

// 2026-11-30 ユーザー指示：追跡番号の「↗」を押すと、配送業者を自動で判断して、その会社の追跡ページを開く。
// 判断はサーバー（tracking-carrier）が3社の結果ページを見て行う。1回目だけ1〜2秒かかり、2回目からはすぐ開く。

export function trackingDigits(value: unknown): string | null {
  const digits = String(value ?? '').replace(/[\s\-ー－]/g, '');
  return /^\d{10,14}$/.test(digits) ? digits : null;
}

const carrierNames: Record<string, string> = { yamato: 'ヤマト', japanpost: '日本郵便', sagawa: '佐川' };
const escape = (text: string) => text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const pretty = (no: string) => no.replace(/^(\d{4})(\d{4})(\d+)$/, '$1-$2-$3');

function page(no: string, title: string, body: string): string {
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title>
<style>body{font-family:system-ui,"Hiragino Sans","Yu Gothic UI",sans-serif;background:#f4f1ea;margin:0;padding:24px;color:#2b2b2b}
.card{background:#fff;border:1px solid #ddd6c8;border-radius:10px;padding:22px 26px;max-width:420px;margin:40px auto}
.no{font-size:13px;color:#666}.big{font-size:18px;font-weight:700;margin:6px 0 12px}.msg{font-size:14px;line-height:1.7}
.spin{display:inline-block;width:14px;height:14px;border:2px solid #b9c7bd;border-top-color:#2f5d43;border-radius:50%;margin-right:8px;vertical-align:-2px;animation:r .8s linear infinite}
@keyframes r{to{transform:rotate(360deg)}}.links{display:flex;gap:8px;margin-top:14px}
.links a{flex:1;text-align:center;border:1px solid #2f5d43;color:#2f5d43;border-radius:6px;padding:8px 0;font-size:13px;text-decoration:none}</style></head>
<body><div class="card"><div class="no">追跡番号 ${escape(pretty(no))}</div>${body}</div></body></html>`;
}

/** 新しいタブで配達状況を開く。クリックの中で呼ぶ（ポップアップを止められないように、先にタブを開く）。 */
export async function openTracking(trackingNo: unknown, purchasedAt?: string | null): Promise<void> {
  const no = trackingDigits(trackingNo);
  if (!no) return;
  const tab = window.open('', '_blank');
  if (!tab) return;
  tab.document.write(page(no, '配送業者を確認しています', '<div class="big"><span class="spin"></span>配送業者を確認しています…</div><div class="msg">ヤマト・日本郵便・佐川に問い合わせています。<br>見つかったら、その会社の追跡ページを開きます。</div>'));
  tab.document.close();
  try {
    const { data, error } = await getSupabase().functions.invoke('tracking-carrier', { body: { tracking_no: no, purchased_at: purchasedAt ?? null } });
    if (error) throw error;
    if (data?.url) { tab.opener = null; tab.location.replace(data.url); return; }
    const links = Object.entries((data?.links ?? {}) as Record<string, string>)
      .map(([carrier, url]) => `<a href="${escape(url)}" rel="noopener noreferrer">${escape(carrierNames[carrier] ?? carrier)}で見る</a>`).join('');
    tab.document.open();
    tab.document.write(page(no, 'まだ登録されていません', `<div class="big">まだどの配送業者にも登録されていません</div><div class="msg">発送直後は、配送会社に記録が出るまで時間がかかることがあります。少したってからもう一度押してください。</div><div class="links">${links}</div>`));
    tab.document.close();
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    tab.document.open();
    tab.document.write(page(no, '確認できませんでした', `<div class="big">配送業者を確認できませんでした</div><div class="msg">${escape(message)}<br>少したってからもう一度押してください。</div>`));
    tab.document.close();
  }
}
