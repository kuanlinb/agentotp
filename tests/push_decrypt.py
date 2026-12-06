import base64, json, sys
import http_ece
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives import serialization
d = json.load(open(sys.argv[1], encoding="utf-8"))
ub = lambda s: base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))
priv = ec.derive_private_key(int.from_bytes(ub(d["ua_private_d"]), "big"), ec.SECP256R1())
pt = http_ece.decrypt(base64.b64decode(d["body"]), private_key=priv, auth_secret=ub(d["auth"]), version="aes128gcm")
h = {k.lower(): v for k, v in d["headers"].items()}
ok1 = pt.decode() == d["expected"]
ok2 = h.get("content-encoding") == "aes128gcm"
ok3 = h.get("authorization", "").startswith("vapid t=") and d["vapid_public"] in h["authorization"]
print(("PASS" if ok1 else "FAIL"), "push payload decrypts to original message")
print(("PASS" if ok2 else "FAIL"), "content-encoding aes128gcm")
print(("PASS" if ok3 else "FAIL"), "VAPID authorization header", h.get("ttl"), h.get("urgency"))
sys.exit(0 if ok1 and ok2 and ok3 else 1)
