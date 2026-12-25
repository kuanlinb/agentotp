"""用官方 Python MCP SDK 連 AgentOTP（Streamable HTTP + Bearer token），並和 pyotp 對答案。
用法：python tests/sdk_test.py BASE test-results/sdk-token.json"""
import asyncio, json, sys
import httpx2, pyotp
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client

BASE, info = sys.argv[1].rstrip("/"), json.load(open(sys.argv[2], encoding="utf-8"))
ok = []
def check(name, cond, detail=""):
    ok.append(bool(cond)); print(("PASS " if cond else "FAIL ") + name + (f"  [{detail}]" if detail else ""))

def valid(secret, **kw):
    t = pyotp.TOTP(secret, **kw); import time; n = time.time()
    return {t.at(n + k * t.interval) for k in (-1, 0, 1)}

async def main():
    client = httpx2.AsyncClient(headers={"Authorization": f"Bearer {info['token']}"})
    async with streamable_http_client(f"{BASE}/mcp", http_client=client) as streams:
        async with ClientSession(streams[0], streams[1]) as s:
            init = await s.initialize()
            check("SDK initialize", init.server_info.name == "agentotp", init.protocol_version)
            tools = (await s.list_tools()).tools
            check("SDK tools/list", {t.name for t in tools} == {"list_2fa_accounts", "get_2fa_code"})
            code_tool = next(t for t in tools if t.name == "get_2fa_code")
            check("SDK get_2fa_code is not read-only", code_tool.annotations.read_only_hint is False)
            lst = await s.call_tool("list_2fa_accounts", {})
            names = {a["issuer"] for a in lst.structured_content["accounts"]}
            check("SDK list (scope all)", {"GitHub", "Exotic", "Dropbox"} <= names, ",".join(sorted(names)))
            for name, kw in (("GitHub", {}), ("Exotic", {"digits": 8, "interval": 60, "digest": __import__("hashlib").sha256}), ("Dropbox", {})):
                r = await s.call_tool("get_2fa_code", {"query": name})
                code = (r.structured_content or {}).get("code")
                check(f"SDK code {name} matches pyotp", code in valid(info["secrets"][name], **kw), code)
            r = await s.call_tool("get_2fa_code", {"query": "does-not-exist"})
            check("SDK unknown account -> isError", r.is_error)

asyncio.run(main())
print(f"\n{sum(ok)}/{len(ok)} passed"); sys.exit(0 if all(ok) else 1)
