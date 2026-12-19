# dsh-code-simplify 代码减法

**只扫刚改动的代码，找出可化简的赘肉，并安全地删掉。**

不扫整库，只看最近的改动：给出 file:line、预计删行数和风险；机械可改的直接帮你改，改前 .bak 备份，测试失败自动回滚。

- **零配置、零 API Key。** 纯静态分析，离线可用。
- **只看 diff。** 支持 `diff`、`staged`、单个 `file`、`dir`。
- **默认安全。** 不加 `confirm:true` 不写文件；每个被改文件先备份 `.bak`；`run_tests:true` 时测试失败自动还原。

## 安装

```bash
dsh plugin --profile web add dsh-code-simplify
```

## 检查规则

| 规则 | 发现什么 | 自动修 |
| --- | --- | --- |
| `boolean-return` | `if (x) return true; else return false;` | ✅ → `return Boolean(x);` / `return !(x);` |
| `duplicate-branch` | `if (c) { A } else { A }` 两个分支完全一样 | 手动 |
| `unused-import` | 文件中从未用到的具名导入 | 手动 |
| `long-function` | 函数体超过 40 行 | — |
| `deep-nesting` | 函数嵌套 ≥ 5 层 | — |

每条发现都带 `file:line`、预计删行数、风险（`info` / `low` / `medium`）和稳定 id（如 `util.js:2:boolean-return`）。

## 工具与命令

| 工具 | 作用 |
| --- | --- |
| `simplify_scan` | 扫描 `diff`（默认）/ `staged` / `file` / `dir`，`max_findings` 控制条数 |
| `simplify_plan` | 把发现排成清理计划；除非 `allow_api_change:true`，否则拦截导出 API 的改动 |
| `simplify_apply` | `confirm:true` 才应用；`run_tests:true` 时测试失败自动回滚 |
| `simplify_report` | 汇总上次扫描：各规则数量、预计可删行数 |

```
/simplify
/simplify staged
/simplify file src/util.js
/simplify plan
/simplify apply
```

## 安全说明

- 没有 `confirm:true` 绝不写文件。
- 每个被修改文件先写 `.bak`；`npm test` 失败时自动还原。
- 不会自动修改导出 API。
- 零依赖、不联网、无遥测。

如果它帮你省了一次清理，⭐ [github.com/liuhange789/dsh-code-simplify](https://github.com/liuhange789/dsh-code-simplify)

MIT © liuhange