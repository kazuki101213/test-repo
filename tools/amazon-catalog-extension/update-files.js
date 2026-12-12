// 2026-12-12：新しい版の全部のファイルが届いたかを確かめる（background.js の自動読み込み直しで使う）。
export const LIST = 'build-files.json';

async function sha256(buffer) {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

// 'ok' か、揃っていない理由を返す
// 新しい manifest.json が使うファイル（一覧に必ず入っているはずのもの）
function manifestFiles(manifest) {
  const names = [manifest?.background?.service_worker, manifest?.action?.default_popup, manifest?.options_ui?.page];
  for (const script of manifest?.content_scripts || []) names.push(...(script.js || []), ...(script.css || []));
  return names.filter(name => typeof name === 'string');
}

export async function filesReady(version, read = name => fetch(chrome.runtime.getURL(name), { cache: 'no-store' }), manifest = null) {
  const response = await read(LIST);
  if (!response.ok) return '一覧なし';
  let list;
  try { list = await response.json(); } catch { return '一覧が読めない'; }
  if (!list || list.version !== version || !list.files || typeof list.files !== 'object') return '一覧が古い';
  const entries = Object.entries(list.files);
  if (!entries.length) return '一覧が空';
  // 一覧の件数と、新しい版の manifest が使うファイルが全部入っているかも確かめる（Codex指摘：一覧の一部だけを見て揃ったと取り違えない）
  if (list.count !== entries.length) return '一覧の件数が合わない';
  for (const name of manifestFiles(manifest)) if (!(name in list.files)) return '一覧に無い: ' + name;
  for (const [name, hash] of entries) {
    if (!/^[A-Za-z0-9._-]+$/.test(name) || name === LIST || name === 'manifest.json' || typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) return '一覧が壊れている';
    const file = await read(name);
    if (!file.ok) return '届いていない: ' + name;
    if (await sha256(await file.arrayBuffer()) !== hash) return '古いまま: ' + name;
  }
  return 'ok';
}

