"""2026-12-12：DELLから共有フォルダ（OneDrive/拡張機能/Amazon商品リスト登録）へ手で配置するときの最後の手順。
変えたファイルを置いたあとに実行する：python publish-shared.py <共有フォルダ> <版>
build-version.js と build-files.json（全部のファイルの指紋）を書き、最後に manifest.json の版を上げる。
拡張機能は、build-files.json の版が新しい版と同じで、全部のファイルが一覧どおりに届いてから読み込み直す（OneDriveは順番どおりに届けないため）。"""
import hashlib, json, os, re, sys

folder, version = sys.argv[1], sys.argv[2]
if not re.fullmatch(r"\d+(\.\d+){0,3}", version):
    raise SystemExit("版の書き方が違います: " + version)

def write(name, text):
    path = os.path.join(folder, name)
    with open(path + ".pending", "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    os.replace(path + ".pending", path)

write("build-version.js", "export const buildVersion = " + json.dumps(version) + ";\n")
files = {}
for name in sorted(os.listdir(folder)):
    if name in ("manifest.json", "build-files.json") or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", name) or name.endswith((".pending", ".tmp")) or not os.path.isfile(os.path.join(folder, name)):
        continue
    with open(os.path.join(folder, name), "rb") as f:
        files[name] = hashlib.sha256(f.read()).hexdigest()
write("build-files.json", json.dumps({"version": version, "count": len(files), "files": files}, ensure_ascii=False, indent=2) + "\n")
with open(os.path.join(folder, "manifest.json"), encoding="utf-8") as f:
    manifest = json.load(f)
manifest["version"] = version
write("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
print("配置しました", version, len(files), "ファイル")
