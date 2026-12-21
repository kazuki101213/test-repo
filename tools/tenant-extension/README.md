# お二人用のフリマ取引サポート（3アプリ化）

長部のDELLで動いている「フリマ取引サポート」（正本：`C:\Users\user\Documents\Codex\fleamarket-extension-v0.1.0`）から、
久保田真由さん・久保田ゆかりさんのアプリにつながる版を作る。正本には何も書かない。

## 作り方（DELLで）

1. `mayu.example.json` を `mayu.json` に写し、お二人のSupabaseができたら値を入れる。
   - `supabase_url`・`anon_key`：お二人のSupabaseの Project URL と公開キー（秘密ではない）。
   - `profiles`：最初は `{}`。空のあいだ、拡張機能は「診断だけ」（読むだけ）で、自動の操作はしない。
2. `python tools/tenant-extension/build_tenant_extension.py tools/tenant-extension/mayu.json`
   - 書き出し先：`C:\Users\user\OneDrive\拡張機能\フリマ取引サポート_真由`（ゆかりさんは `_ゆかり`）。
   - 正本を直したあとや設定を変えたあとに同じコマンドを流すと、`reload-marker.json` が変わり、
     お二人のChromeが1分ほどで自動で読み込み直す（フォルダがお二人のPCに同期されている場合）。

## 担当の一覧（profiles）の入れ方

お二人が自分のChromeに拡張機能を入れ、各サイトでアカウントを登録したあと、
Chromeごとの番号（拡張機能が最初に作る diagnosticInstance）と、サイト上の名前を聞いて入れる。

```json
"profiles": {
  "<Chromeの番号>": [
    {"id": "mercari-1", "name": "<メルカリ上の名前>", "listUrl": "https://jp.mercari.com/mypage/purchases"}
  ]
}
```

枠は mercari-1/2・auctions-1/2・flea-1/2・rakuma-1。同じ枠を2つのChromeに入れると止まる。

## 変えるもの・写さないもの

- 変える：Supabaseの接続先・公開キー・ログイン情報の保存名、管理アプリ・納品アプリの場所、担当の一覧、名前に（真由）など。
- 写さない：DELLの実行依頼（`*-request.json`）、控え・一時ファイル、調査用スクリプト（`*.mjs`）、結果ファイル、SQL。
- 置き換える場所の数が想定と違う・長部の値が残る、のどちらかなら止まる。
