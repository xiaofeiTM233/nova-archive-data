# 文档索引（nova-archive-data）

> 本项目文档的入口。数据包消费侧的文档在 [nova-archive/docs](../../nova-archive/docs/README.md)。

## 本仓库文档

| 文档 | 是什么 | 什么时候读 |
|---|---|---|
| [`parser.md`](./parser.md) | **解析管线唯一权威**：Lua 词法/语法 → 命令 IR → passes → 布局；帧栈、四套选项方言、魔术字清单 | 动 `src/parse/` `src/shared/` |
| [`parser-universal.md`](./parser-universal.md) | 通用 `.bytes` 解析器切换记录 + LuaS 字节码标题提取 + LuaS→unluac 反编译链（2026-10-25；738/738 全过、208 篇 88775 条命令流） | 动 `src/parse/table-bytes.ts`、`src/parse/luas-strings.ts`、build 脚本表解析 |
| [`plan-typescript.md`](./plan-typescript.md) | **计划草案**：管线全 TS 化（删 Python/Java/reencode）、改用 ss-lua + ss-data 第三方源、云上构建部署（Vercel / Cloudflare）与验收门禁 | 动 `scripts/`、准备切换数据源或上云时 |
| [`deploy.md`](./deploy.md) | Vercel 静态分发：构建命令、环境变量禁忌、Deploy Hook 定时更新、端点校验 | 首次接入或改部署方式 |
| [`layout.md`](./layout.md) | 主线线路图布局的来源：官方 prefab 手摆结构、车道归一化规则、`tools/extract_mainline_layout.py` 提取与比对 | 换章、上游更新、线路图错位时 |
| [`parser-bytes.md`](./parser-bytes.md) | 旧 `.bytes` 表解析器正确性验证报告（已归档，通用解析器已上线） | 追溯解析器正确性论证 |

## 相关文档（查看器侧）

| 文档 | 是什么 |
|---|---|
| [`../nova-archive/docs/data-model.md`](../../nova-archive/docs/data-model.md) | 数据包规范：manifest 契约、9 大类目录、TS 类型、线路图模型 |
| [`../nova-archive/docs/overview.md`](../../nova-archive/docs/overview.md) | 查看器架构与目录结构 |
| [`../nova-archive/docs/progress.md`](../../nova-archive/docs/progress.md) | 项目状态与需求清单 |

## 维护规则

- 新增文档先在此登记，再写正文。
- 本仓库只放「数据生产」相关文档；渲染/交互/视觉类文档归查看器。
- 归档文档只追加状态标注与勘误，不回写正文。
