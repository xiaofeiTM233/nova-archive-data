# -*- coding: utf-8 -*-
"""StellaSora .arcx 解包器 (v102 格式, 移植自 fkStellaSora/ArchiveParser)"""
import json, os, struct, sys, hashlib
import lz4.block

KEY_STR = "&^^%#$#_$!@![]<_>?GHBFR_7481SDR_"
GLOBAL_KEY = KEY_STR.encode("utf-8")
MAGIC = 0x5241421A
XXTEA_KEY_SEED = struct.pack("<I", 0xFF * 0xFF)   # 0xFE01
XXTEA_KEY = list(struct.unpack("<4I", hashlib.md5(XXTEA_KEY_SEED).digest()))

def xor_crypt(data: bytearray) -> bytes:
    klen = len(GLOBAL_KEY)
    return bytes(b ^ GLOBAL_KEY[i % klen] for i, b in enumerate(data))

def lz4_decode(data: bytes, origin: int) -> bytes:
    if origin == 0:
        return b""
    return lz4.block.decompress(data, uncompressed_size=origin)

# ---------- XXTEA (xxtea.org 参考实现语义) ----------
def _mx(z, y, s, k, p, e):
    return (((z >> 5) ^ ((y << 2) & 0xFFFFFFFF)) + ((y >> 3) ^ ((z << 4) & 0xFFFFFFFF))) ^ ((s ^ y) + (k[(p & 3) ^ e] ^ z)) & 0xFFFFFFFF

def xxtea_decrypt(data: bytes, key=XXTEA_KEY) -> bytes:
    n = len(data) // 4
    if n < 2:
        return data
    v = list(struct.unpack("<%dI" % n, data))
    delta = 0x9E3779B9
    rounds = 6 + 52 // n
    s = (rounds * delta) & 0xFFFFFFFF
    y = v[0]
    while s != 0:
        e = (s >> 2) & 3
        for p in range(n - 1, 0, -1):
            z = v[p - 1]
            v[p] = (v[p] - _mx(z, y, s, key, p, e)) & 0xFFFFFFFF
            y = v[p]
        z = v[n - 1]
        v[0] = (v[0] - _mx(z, y, s, key, 0, e)) & 0xFFFFFFFF
        y = v[0]
        s = (s - delta) & 0xFFFFFFFF
    raw = struct.pack("<%dI" % n, *v)
    # xxtea.org 约定: 末 4 字节 = 原始长度
    out_len = struct.unpack_from("<I", raw, (n - 1) * 4)[0]
    if 0 < out_len <= (n - 1) * 4:
        return raw[:out_len]
    return raw

def decode_stream(data: bytes, origin: int, compressed: bool, encrypted: bool) -> bytes:
    d = data
    if encrypted:
        d = xor_crypt(d)
    if compressed:
        d = lz4_decode(d, origin)
    return d

def unpack(arcx_path: str, out_dir: str, ext_default: str):
    hash_names = {}
    lst = os.path.join(os.path.dirname(os.path.abspath(__file__)), "ss_tools", "fk", "HashName.lst")
    if os.path.exists(lst):
        hash_names = json.load(open(lst, encoding="utf-8"))
    data = open(arcx_path, "rb").read()
    magic, version, flag, origin_size, size, count = struct.unpack_from("<6I", data, 0)
    assert magic == MAGIC, f"magic 不符: {magic:#x}"
    hdr_enc, hdr_cmp = bool(flag & 0x10), bool(flag & 0x01)
    blk_enc, blk_cmp = bool(flag & 0x1000), bool(flag & 0x100)
    print(f"{os.path.basename(arcx_path)}: v{version} 条目{count} 头加密{hdr_enc} 头压缩{hdr_cmp} 块加密{blk_enc} 块压缩{blk_cmp}")
    entry_raw = decode_stream(data[24:24 + size], origin_size, hdr_cmp, hdr_enc)
    entries = []
    off = 0
    for _ in range(count):
        h, blk_off, orig_sz, sz = struct.unpack_from("<QIII", entry_raw, off)
        entries.append((h, blk_off, orig_sz, sz))
        off += 20
    os.makedirs(out_dir, exist_ok=True)
    ok = 0
    for h, blk_off, orig_sz, sz in entries:
        raw = data[blk_off:blk_off + sz]
        d = decode_stream(raw, orig_sz, blk_cmp, blk_enc)
        d = xxtea_decrypt(d)
        name = hash_names.get(f"{h:016X}")
        if name:
            rel = name.replace("/", os.sep)
        else:
            rel = f"{h:016X}.{ext_default}"
        outp = os.path.join(out_dir, rel)
        os.makedirs(os.path.dirname(outp) or out_dir, exist_ok=True)
        open(outp, "wb").write(d)
        ok += 1
    print(f"解包完成: {ok}/{count} -> {out_dir}")

if __name__ == "__main__":
    base = r"D:\bilibili Game\StellaSora\StellaSora Game\Persistent_Store"
    out_root = r"C:\Users\Administrator\WorkBuddy\2026-10-07-00-56-19\unpacked"
    unpack(os.path.join(base, "Tables", "data.arcx"), os.path.join(out_root, "data"), "bin")
    unpack(os.path.join(base, "Scripts", "lua.arcx"), os.path.join(out_root, "lua"), "lua")
