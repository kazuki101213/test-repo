#!/usr/bin/env bash
# 3アプリ化 第2段階（2026-12-17）：同じプログラムから、お二人それぞれの管理アプリ・納品アプリを作って _site/<名前>/ に置く。
# 接続先（<名前>_SUPABASE_URL と <名前>_SUPABASE_ANON_KEY）が両方ある人だけ作る。片方だけなら止める（設定の入れ忘れに気づくため）。
# 長部のアプリ（_site/admin・_site/delivery・_site/serve）には触らない。先に長部の分を作り終えてから呼ぶ。
set -euo pipefail

: "${PAGES_BASE_URL:?PAGES_BASE_URL がありません}"
repo_name="${GITHUB_REPOSITORY#*/}"
pages_root="${PAGES_BASE_URL%/}"
built=0

build_tenant() {
  local name="$1" url="$2" key="$3"
  if [ -z "$url" ] && [ -z "$key" ]; then
    echo "$name: 接続先がまだ登録されていないので作りません"
    return 0
  fi
  if [ -z "$url" ] || [ -z "$key" ]; then
    echo "$name: 接続先のURLと公開キーの片方しか登録されていません" >&2
    exit 1
  fi
  for app in admin delivery; do
    VITE_SUPABASE_URL="$url" \
    VITE_SUPABASE_ANON_KEY="$key" \
    VITE_ADMIN_APP_URL="$pages_root/$name/admin/" \
    VITE_DELIVERY_APP_URL="$pages_root/$name/delivery/" \
      pnpm --dir "apps/$app" exec vite build --base "/$repo_name/$name/$app/" --outDir "dist-$name"
    mkdir -p "_site/$name/$app"
    cp -R "apps/$app/dist-$name/." "_site/$name/$app/"
    rm -rf "apps/$app/dist-$name"
    # 長部のアプリの接続先が混ざっていないことを確かめる
    if grep -rqs "${OSABE_SUPABASE_URL:-__none__}" "_site/$name/$app"; then
      echo "$name/$app に長部のアプリの接続先が入っています" >&2
      exit 1
    fi
    printf '{"commit":"%s"}\n' "${GITHUB_SHA:-local}" > "_site/$name/$app/release.json"
  done
  built=$((built + 1))
  echo "$name: 管理アプリと納品アプリを作りました"
}

build_tenant mayu "${MAYU_SUPABASE_URL:-}" "${MAYU_SUPABASE_ANON_KEY:-}"
build_tenant yukari "${YUKARI_SUPABASE_URL:-}" "${YUKARI_SUPABASE_ANON_KEY:-}"
echo "お二人のアプリ：${built}人分を作りました"
