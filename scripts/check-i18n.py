# 檢查：介面和伺服器程式裡，除了 i18n 字典和註解，不能有中文字（字串都要放進字典）
# 用法：py scripts/check-i18n.py
import re
import subprocess
import sys

HAN = re.compile(r"[一-鿿　-〿＀-￯]")
files = subprocess.check_output(["git", "ls-files", "-co", "--exclude-standard", "web/src", "worker", "shared"], text=True).split()
bad = 0
for f in files:
    p = f.replace("\\", "/")
    if not p.endswith((".ts", ".tsx")) or "/i18n/" in p or "components/ui/" in p:
        continue
    in_block = False
    for i, line in enumerate(open(f, encoding="utf-8"), 1):
        s = line.strip()
        if in_block:
            in_block = "*/" not in s
            continue
        if s.startswith("/*") or s.startswith("{/*"):
            in_block = "*/" not in s
            continue
        if s.startswith(("//", "*")):
            continue
        code = re.split(r"\s//\s", line)[0]
        code = re.sub(r"\{/\*.*?\*/\}", "", code)
        if HAN.search(code):
            bad += 1
            print(f"{p}:{i}: {s[:110]}")
print(f"{bad} line(s) with Chinese outside i18n files")
sys.exit(1 if bad else 0)
