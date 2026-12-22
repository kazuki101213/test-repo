import { buildVersion } from './build-version.js';

const status = document.querySelector('#owner-status');

// 新しい版への自動切り替えの状態（最後に確かめた時刻と結果）を出す（2026-12-07）
chrome.storage.local.get('localUpdateCheck').then(({ localUpdateCheck: c }) => {
  const line = document.createElement('p');
  line.className = 'update-check';
  line.style.cssText = 'margin-top:8px;font-size:11px;color:#666;';
  const running = chrome.runtime.getManifest().version;
  if (!c) { line.textContent = `版 ${running}（自動更新の確認はまだ）`; }
  else {
    const at = new Date(c.at).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    const state = c.result === 'same' ? '最新' : c.result === 'waiting' ? `新しい版 ${c.found} を待機中（${c.typing ? '入力中のため。打ち終わって30分後に切り替え' : '処理中のため'}）` : c.result === 'reloading' ? `新しい版 ${c.found} に切り替え中` : `確認できない：${c.result.replace(/^error: /, '')}`;
    line.textContent = `版 ${running}・最後の確認 ${at}・${state}`;
  }
  document.querySelector('main').append(line);
}).catch(() => {});
const select = document.querySelector('#catalog-owner');

if (chrome.runtime.getManifest().version !== buildVersion) {
  document.querySelector('#owner-picker').hidden = true;
  status.textContent = '拡張機能の更新画面で「Amazon 商品リスト登録」の ↻ を押し、Amazonの商品ページを再読み込みしてください。';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'primary';
  button.textContent = '拡張機能の更新画面を開く';
  button.addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/' }));
  document.querySelector('main').append(button);
} else {
  let confirmed = '';
  async function selectOwner(type, ownerId) {
    select.disabled = true;
    try {
      const reply = await chrome.runtime.sendMessage({ type, ownerId });
      if (!reply?.ok) throw new Error(reply?.message || '管理者を読み込めませんでした。');
      const { owners, ownerId: selected } = reply.data;
      select.replaceChildren(...owners.map(owner => new Option(owner.display_name || owner.name, owner.id)));
      confirmed = selected;
      status.textContent = type === 'set-owner' ? '登録先を変更しました。' : owners.length ? '' : '選べる管理者がいません。';
    } catch (error) {
      status.textContent = error.message;
    } finally {
      select.value = confirmed;
      // 登録先はログインしている人で決まるので、ここでは選べない（表示だけ）。
      select.disabled = true;
    }
  }
  select.addEventListener('change', () => void selectOwner('set-owner', select.value));
  void selectOwner('owner-options');
}
