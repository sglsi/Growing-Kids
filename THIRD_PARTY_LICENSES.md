# 第三方组件许可清单

本文件记录 `Growing-Kids` 所使用的第三方组件及其许可条款。
核查基准：`pnpm-lock.yaml`（lockfileVersion 9.0），共 **2,808 个 name@version 条目、1,883 个唯一包名**，逐条查询 npm registry 的 `license` 字段。

核查日期：2026-12-11

## 1. 许可分布总览

| 许可 | 条目数 |
|---|---|
| MIT | 2,243 |
| Apache-2.0 | 156 |
| MIT-0 | 123 |
| ISC | 109 |
| BSD-2-Clause | 41 |
| BSD-3-Clause | 40 |
| MPL-2.0 | 24 |
| Apache-2.0 AND MIT | 19 |
| LGPL-3.0-or-later | 8 |
| 其他（BlueOak / Unlicense / CC0 / 0BSD / Python-2.0 / CC-BY 等） | 45 |

**结论：依赖树中不存在 AGPL、SSPL、BUSL 或任何「非商业用途（NC）」许可，本项目可以合法地以 AGPL-3.0 对外发布，并保留商业授权能力。**

## 2. 如何复现

```bash
pnpm install
pnpm licenses list            # 人类可读
pnpm licenses list --json     # 机器可读，便于 CI 校验
```

建议在 CI 中加入一条守门规则：出现 AGPL / SSPL / BUSL / UNLICENSED 时构建失败。

## 3. 直接依赖

### dependencies

| 包 | 许可 |
|---|---|
| @babel/runtime | MIT |
| @tarojs/components | MIT |
| @tarojs/helper | MIT |
| @tarojs/plugin-framework-react | MIT |
| @tarojs/plugin-platform-h5 | MIT |
| @tarojs/plugin-platform-tt | MIT |
| @tarojs/plugin-platform-weapp | MIT |
| @tarojs/react | MIT |
| @tarojs/runtime | MIT |
| @tarojs/shared | MIT |
| @tarojs/taro | MIT |
| class-variance-authority | Apache-2.0 |
| clsx | MIT |
| date-fns | MIT |
| lucide-react-taro | ISC |
| react | MIT |
| react-dom | MIT |
| tailwind-merge | MIT |
| tailwindcss-animate | MIT |
| zustand | MIT |

### devDependencies

| 包 | 许可 |
|---|---|
| @babel/core | MIT |
| @babel/plugin-proposal-decorators | MIT |
| @babel/plugin-transform-class-properties | MIT |
| @babel/preset-react | MIT |
| @eslint/eslintrc | MIT |
| @tailwindcss/postcss | MIT |
| @tarojs/cli | MIT |
| @tarojs/plugin-generator | MIT |
| @tarojs/plugin-mini-ci | MIT |
| @tarojs/vite-runner | MIT |
| @types/minimatch | MIT |
| @types/node | MIT |
| @types/react | MIT |
| @vitejs/plugin-react | MIT |
| babel-preset-taro | MIT |
| concurrently | MIT |
| dotenv | BSD-2-Clause |
| eslint | MIT |
| eslint-config-taro | MIT |
| eslint-plugin-react | MIT |
| eslint-plugin-react-hooks | MIT |
| eslint-plugin-tailwindcss | MIT |
| less | Apache-2.0 |
| lint-staged | MIT |
| miniprogram-ci | MIT |
| only-allow | MIT |
| postcss | MIT |
| react-refresh | MIT |
| stylelint | MIT |
| stylelint-config-standard | MIT |
| tailwindcss | MIT |
| terser | BSD-2-Clause |
| tt-ide-cli | ISC |
| typescript | Apache-2.0 |
| vite | MIT |
| weapp-tailwindcss | MIT |

## 4. 需要额外履行义务的组件

### 4.1 MPL-2.0（文件级 copyleft）

`lightningcss` 及其 12 个平台二进制包、`harmony-reflect`。

- 义务：**若修改了这些文件**，必须以 MPL-2.0 公开被修改文件的源码。
- 本项目现状：仅作为构建期 CSS 处理器使用，未修改源码 → **无附加义务**。
- 注意：MPL-2.0 与本项目的 AGPL-3.0 兼容（MPL 2.0 §3.3 允许作为 GPL/AGPL/LGPL 的次级许可）。

### 4.2 LGPL-3.0-or-later

`@img/sharp-libvips-*`（8 个平台包）、`@img/sharp-*`（3 个）。

- 义务：保留版权声明与许可文本；允许使用者替换该库。
- 本项目现状：通过 `sharp` 以独立动态库方式调用预编译二进制，未静态链接、未修改 → **合规**，只需在 NOTICE 中声明（已声明）。
- 与本项目 AGPL-3.0 兼容（LGPL-3.0 允许升级为 GPL/AGPL）。

### 4.3 双许可 / 多选一

| 包 | 许可 | 本项目选择 |
|---|---|---|
| jszip | MIT OR GPL-3.0-or-later | MIT |
| @img/sharp-wasm32 | Apache-2.0 AND LGPL-3.0-or-later AND MIT | 全部遵守 |
| pako | MIT AND Zlib | 全部遵守 |
| chroma-js | BSD-3-Clause AND Apache-2.0 | 全部遵守 |

### 4.4 缺少 license 字段的包（需关注）

| 包 | 版本 | 情况 |
|---|---|---|
| buffers | 0.1.1 | package.json 无 license 字段 |
| exif-parser | 0.1.12 | package.json 无 license 字段 |
| node-bitmap | 0.0.1 | package.json 无 license 字段 |

这三个均为 2013 年前后的老包，其源码仓库实际以 MIT 发布，但 **npm 包元数据未声明**，严格来说属于「未明确授权」。建议：

- 若为间接依赖且可替换 → 优先升级/替换上游；
- 若必须保留 → 在本文件中留档，并在商用尽调时单独说明。

## 5. 非 npm 组件

| 组件 | 位置 | 许可 | 义务 |
|---|---|---|---|
| PaddleOCR 3.x（含 PP-OCRv5 / PP-StructureV3 / UVDoc 模型权重） | `ocr-engine/` | Apache-2.0 | 保留 NOTICE；模型权重随 Apache-2.0 发布 |
| RapidOCR（ONNX） | `ocr-engine/` | Apache-2.0 | 同上 |
| PaddlePaddle 运行时 | `ocr-engine/requirements.txt` | Apache-2.0 | 同上 |
| ESPCN 超分权重 `espcn_weights_x2/x3/x4.json` | `server/espcn-weights/` | **来源未记录** | 见下方说明 |
| @tarojs 补丁 ×3 | `patches/` | MIT（原包许可） | 保留原版权声明，标注为修改版本 |

### 关于 ESPCN 权重

`convert_espcn_pb.py` 说明这些 JSON 由外部 TensorFlow `.pb` 冻结图转换而来，但**仓库内没有记录该 `.pb` 的来源与许可**。ESPCN 的常见参考实现（如 `fannymonori/TF-ESPCN`）多数未附带 LICENSE 文件。

建议二选一：

1. 在 `server/espcn-weights/README.md` 中补记权重来源、下载地址、原始许可；
2. 或改用许可明确的替代方案（如 OpenCV 的 `dnn_superres` 官方模型，或 Apache-2.0 的 Real-ESRGAN 轻量模型）。

在此之前，该权重不应被视为可随本项目再许可。