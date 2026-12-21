"""久保田さんお二人用の「フリマ取引サポート」を作る（3アプリ化）。

長部のDELLで動いている拡張機能（正本の稼働フォルダ）を読み、
お二人それぞれのアプリにつながる版を、別のフォルダに書き出す。正本には何も書かない。

  python tools/tenant-extension/build_tenant_extension.py tools/tenant-extension/mayu.json

変えるもの
  - Supabaseの接続先・公開キー・ログイン情報の保存名（sb-<ref>-auth-token）
  - 管理アプリ・納品アプリの場所（GitHub Pages の /test-repo/<名前>/admin/・/delivery/）
  - 担当の一覧（production-plan.js の profiles）：設定ファイルの profiles に置き換える。
    空なら、どのChromeも「診断だけ」（読むだけ）で、自動の操作はしない。
  - 拡張機能の名前に（真由）などを付ける。版の番号は正本と同じ。
写さないもの
  - DELLの実行依頼（*-request.json）・控え・一時ファイル・調査用スクリプト・結果ファイル・SQL。
決まり
  - 置き換える場所が想定の数と違えば止める（正本の作りが変わったら気づくため）。
  - 書き出したあと、長部の接続先・公開キー・DELLのChromeの番号が残っていたら止める。
  - 同じ材料なら同じ revision になり、お二人のChromeは読み込み直さない。材料が変われば
    reload-marker.json の revision が変わり、お二人のChromeが1分ほどで自動で読み込み直す。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import sys
import tempfile
import uuid
from pathlib import Path

DEFAULT_SOURCE = Path(r"C:\Users\user\Documents\Codex\fleamarket-extension-v0.1.0")
DEFAULT_OUT_ROOT = Path(r"C:\Users\user\OneDrive\拡張機能")
OSABE_REF = "xgoppuqoqeppckyunnvx"
OSABE_ADMIN = "https://bussan-admin.vercel.app"
OSABE_DELIVERY = "https://test-repo-delivery.vercel.app"
PAGES_ORIGIN = "https://kazuki101213.github.io"
SLOT_IDS = {"mercari-1", "mercari-2", "auctions-1", "auctions-2", "flea-1", "flea-2", "rakuma-1"}
LIST_URLS = {
    "mercari": "https://jp.mercari.com/mypage/purchases",
    "auctions": "https://auctions.yahoo.co.jp/my/won",
    "flea": "https://paypayfleamarket.yahoo.co.jp/my/purchase",
    "rakuma": "https://fril.jp/buy",
}
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
COPY_SUFFIXES = {".js", ".html", ".css"}
COPY_NAMES = {"manifest.json", "package.json", "README.md", "install.ps1", "start-install.cmd"}


class BuildError(Exception):
    pass


def fail(message: str) -> None:
    raise BuildError(message)


def load_config(path: Path) -> dict:
    config = json.loads(path.read_text(encoding="utf-8", newline=""))
    tenant = config.get("tenant", "")
    if not re.fullmatch(r"[a-z]+", tenant):
        fail("tenant は英小文字だけにしてください（例 mayu）")
    if not config.get("label"):
        fail("label（拡張機能の名前に付ける呼び名）がありません")
    url = config.get("supabase_url", "")
    m = re.fullmatch(r"https://([a-z0-9]{20})\.supabase\.co", url)
    if not m:
        fail("supabase_url は https://<20文字>.supabase.co の形にしてください")
    if m.group(1) == OSABE_REF:
        fail("supabase_url が長部のSupabaseです")
    config["ref"] = m.group(1)
    key = config.get("anon_key", "")
    if not key or "'" in key or "\\" in key:
        fail("anon_key（公開キー）がありません")
    base = f"{PAGES_ORIGIN}/test-repo/{tenant}/"
    if config.get("admin_url") != base + "admin/":
        fail(f"admin_url は {base}admin/ にしてください")
    if config.get("delivery_url") != base + "delivery/":
        fail(f"delivery_url は {base}delivery/ にしてください")
    profiles = config.get("profiles", {})
    if not isinstance(profiles, dict):
        fail("profiles は Chromeの番号 → アカウントの一覧 の形にしてください")
    used: set[str] = set()
    for instance, accounts in profiles.items():
        if not UUID_RE.fullmatch(instance):
            fail(f"Chromeの番号の形が違います: {instance}")
        if not isinstance(accounts, list) or not accounts:
            fail(f"{instance} のアカウントが空です")
        for account in accounts:
            slot = account.get("id")
            if slot not in SLOT_IDS:
                fail(f"アカウントの枠が違います: {slot}")
            if slot in used:
                fail(f"同じ枠が2つのChromeにあります: {slot}")
            used.add(slot)
            if not account.get("name"):
                fail(f"{slot} のサイト上の名前がありません")
            if account.get("listUrl") != LIST_URLS[slot.split("-")[0]]:
                fail(f"{slot} の listUrl が違います")
    return config


def replace_exact(text: str, old: str, new: str, count: int, where: str) -> str:
    found = text.count(old)
    if found != count:
        fail(f"{where}：置き換える所が {count} か所のはずが {found} か所でした（{old[:60]}）")
    return text.replace(old, new)


def source_files(source: Path) -> list[Path]:
    files = []
    for path in sorted(source.iterdir()):
        if not path.is_file():
            continue  # 控え・作業用のフォルダは写さない
        name = path.name
        if ".bak" in name or ".tmp" in name or name.endswith("-previous"):
            continue
        if name in COPY_NAMES or path.suffix in COPY_SUFFIXES:
            files.append(path)
    return files


def transform(build: Path, config: dict, source_plan: dict) -> None:
    ref = config["ref"]
    admin = config["admin_url"]
    delivery = config["delivery_url"]

    core = (build / "core.js").read_text(encoding="utf-8", newline="")
    core = replace_exact(core, f"export const API = 'https://{OSABE_REF}.supabase.co';",
                         f"export const API = '{config['supabase_url']}';", 1, "core.js")
    key_matches = re.findall(r"export const PUBLIC_KEY = '[^']*';", core)
    if len(key_matches) != 1:
        fail(f"core.js：公開キーの行が1つのはずが {len(key_matches)} でした")
    core = core.replace(key_matches[0], f"export const PUBLIC_KEY = '{config['anon_key']}';")
    (build / "core.js").write_text(core, encoding="utf-8", newline="")

    bg = (build / "background.js").read_text(encoding="utf-8", newline="")
    bg = replace_exact(bg, f"['{OSABE_DELIVERY}/*','{OSABE_ADMIN}/*']", f"['{delivery}*','{admin}*']", 2, "background.js")
    bg = replace_exact(bg, f"'sb-{OSABE_REF}-auth-token'", f"'sb-{ref}-auth-token'", 1, "background.js")
    (build / "background.js").write_text(bg, encoding="utf-8", newline="")

    seller = (build / "seller-runtime.js").read_text(encoding="utf-8", newline="")
    seller = replace_exact(seller, f"'{OSABE_REF}.supabase.co'", f"'{ref}.supabase.co'", 1, "seller-runtime.js")
    (build / "seller-runtime.js").write_text(seller, encoding="utf-8", newline="")

    # アスクルの経費の取り込み（DELLの実行依頼でだけ動く。お二人の版では依頼ファイルが無いので動かない）も、念のため付け替える。
    askul = (build / "askul-expense-import.js").read_text(encoding="utf-8", newline="")
    admin_path = admin[len(PAGES_ORIGIN):]
    askul = replace_exact(askul, f"const adminOrigin = '{OSABE_ADMIN}';", f"const adminOrigin = '{admin.rstrip('/')}';", 1, "askul-expense-import.js")
    askul = replace_exact(askul, f"location.origin !== '{OSABE_ADMIN}' || location.pathname !== '/'",
                          f"location.origin !== '{PAGES_ORIGIN}' || location.pathname !== '{admin_path}'", 1, "askul-expense-import.js")
    (build / "askul-expense-import.js").write_text(askul, encoding="utf-8", newline="")

    manifest = json.loads((build / "manifest.json").read_text(encoding="utf-8-sig"))
    hosts = manifest["host_permissions"]
    for old in (f"{OSABE_ADMIN}/*", f"{OSABE_DELIVERY}/*", f"https://{OSABE_REF}.supabase.co/*"):
        if hosts.count(old) != 1:
            fail(f"manifest.json：{old} が1つのはずが {hosts.count(old)} でした")
        hosts.remove(old)
    hosts += [f"{PAGES_ORIGIN}/*", f"{config['supabase_url']}/*"]
    manifest["name"] = f"{manifest['name']}（{config['label']}）"
    (build / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")

    plan = dict(source_plan)
    plan["profiles"] = config.get("profiles", {})
    plan["amazonServiceFeeProfile"] = None  # Amazonの料金の週1確認は長部のDELLのChromeだけ
    (build / "production-plan.js").write_text(
        "export const PRODUCTION_PLAN=" + json.dumps(plan, ensure_ascii=False, indent=2) + ";\n", encoding="utf-8", newline="\n")


def read_plan(source: Path) -> dict:
    text = (source / "production-plan.js").read_text(encoding="utf-8-sig")
    prefix = "export const PRODUCTION_PLAN="
    if not text.startswith(prefix):
        fail("production-plan.js の形が想定と違います")
    body = text[len(prefix):].strip()
    if not body.endswith(";"):
        fail("production-plan.js の終わりの形が想定と違います")
    return json.loads(body[:-1])


def dell_instances(plan: dict) -> set[str]:
    found = set(plan.get("profiles", {}).keys())
    if plan.get("amazonServiceFeeProfile"):
        found.add(plan["amazonServiceFeeProfile"])
    return found


def check_leftovers(build: Path, plan: dict, osabe_key: str) -> None:
    forbidden = [OSABE_REF, OSABE_ADMIN, OSABE_DELIVERY, osabe_key]
    problems = []
    for path in build.iterdir():
        text = path.read_text(encoding="utf-8-sig", errors="replace")
        for word in forbidden:
            if word in text:
                problems.append(f"{path.name} に長部の値が残っています（{word[:30]}）")
    plan_text = (build / "production-plan.js").read_text(encoding="utf-8", newline="")
    for instance in dell_instances(plan):
        if instance in plan_text:
            problems.append(f"production-plan.js にDELLのChromeの番号が残っています（{instance}）")
    if problems:
        fail("\n".join(problems))


def build(config_path: Path, source: Path, out_root: Path) -> Path:
    config = load_config(config_path)
    if not (source / "manifest.json").exists():
        fail(f"正本のフォルダが見つかりません: {source}")
    source_marker = json.loads((source / "reload-marker.json").read_text(encoding="utf-8-sig"))
    source_manifest = json.loads((source / "manifest.json").read_text(encoding="utf-8-sig"))
    if source_marker.get("ready") is not True or source_marker.get("version") != source_manifest.get("version"):
        fail("正本が更新の途中です（reload-marker.json と manifest.json の版が違う）。少し待ってからやり直してください")
    osabe_key = re.search(r"export const PUBLIC_KEY = '([^']*)';", (source / "core.js").read_text(encoding="utf-8", newline="")).group(1)
    plan = read_plan(source)
    out = out_root / f"フリマ取引サポート_{config['label']}"
    if out.resolve() == source.resolve():
        fail("書き出し先が正本と同じです")

    with tempfile.TemporaryDirectory(prefix="tenant-ext-") as tmp:
        stage = Path(tmp) / "build"
        stage.mkdir()
        files = source_files(source)
        for path in files:
            shutil.copy2(path, stage / path.name)
        transform(stage, config, plan)

        digest = hashlib.sha256()
        for path in sorted(stage.iterdir()):
            if path.name == "build.js":
                continue
            digest.update(path.name.encode())
            digest.update(path.read_bytes())
        revision = str(uuid.uuid5(uuid.NAMESPACE_URL, f"tenant-extension:{config['tenant']}:{digest.hexdigest()}"))
        (stage / "build.js").write_text(f'export const LOADED_BUILD="{revision}";', encoding="utf-8", newline="")
        check_leftovers(stage, plan, osabe_key)

        out.mkdir(parents=True, exist_ok=True)
        # 読み込み直しの合図（reload-marker.json）は、ほかのファイルを全部置いてから最後に書く。
        marker_path = out / "reload-marker.json"
        old_marker = None
        if marker_path.exists():
            old_marker = json.loads(marker_path.read_text(encoding="utf-8-sig"))
        if old_marker and old_marker.get("revision") == revision and old_marker.get("version") == source_manifest["version"]:
            print(f"変わりなし：{out}（revision {revision}）")
            return out
        if old_marker:
            marker_path.write_text("\ufeff" + json.dumps({**old_marker, "ready": False}, ensure_ascii=False), encoding="utf-8", newline="")
        wanted = {p.name for p in stage.iterdir()} | {"reload-marker.json"}
        for path in out.iterdir():
            if path.is_file() and path.name not in wanted:
                path.unlink()
        for path in stage.iterdir():
            shutil.copy2(path, out / path.name)
        marker = {"revision": revision, "version": source_manifest["version"], "ready": True}
        marker_path.write_text("\ufeff" + json.dumps(marker, ensure_ascii=False), encoding="utf-8", newline="")
    print(f"作成：{out}（版 {source_manifest['version']}、revision {revision}、ファイル {len(files) + 1} 個、担当のChrome {len(config.get('profiles', {}))} 台）")
    return out


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="お二人用のフリマ取引サポートを作る")
    parser.add_argument("config", type=Path)
    parser.add_argument("--source", type=Path, default=DEFAULT_SOURCE)
    parser.add_argument("--out-root", type=Path, default=DEFAULT_OUT_ROOT)
    args = parser.parse_args(argv)
    try:
        build(args.config, args.source, args.out_root)
    except BuildError as error:
        print(f"止めました：{error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
