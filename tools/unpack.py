# -*- coding: utf-8 -*-
"""解包游戏的 arcx 包（Tables/data.arcx + Scripts/lua.arcx）。

游戏安装路径从环境变量 NOVA_GAME_DIR 取，默认按本机常见安装位置；
解包产物落在仓库的 work/unpacked2 下（work/ 已 gitignore）。
"""
import importlib.util
import os

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "ss_unpack_arcx.py")
BASE = os.environ.get(
    "NOVA_GAME_DIR", r"D:\bilibili Game\StellaSora\StellaSora Game\Persistent_Store"
)
OUT = os.path.join(os.path.dirname(HERE), "work", "unpacked2")

spec = importlib.util.spec_from_file_location("u", SRC)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
m.unpack(os.path.join(BASE, "Tables", "data.arcx"), os.path.join(OUT, "data2"), "bin")
m.unpack(os.path.join(BASE, "Scripts", "lua.arcx"), os.path.join(OUT, "lua2"), "lua")
