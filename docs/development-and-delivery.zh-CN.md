# 开发与交付

[English](development-and-delivery.md)

## 本地检查

```sh
npm test                 # 全部 Node 与 Python 单元测试
npm run test:node        # 只跑 Node（tests/*.test.mjs）
npm run test:python      # 只跑 Python（pytest -n auto）
node --test tests/<file>.test.mjs   # 单个文件
npm run test:e2e:golden  # 黄金用户流程（约 20 分钟）
```

浏览器测试入口：

| 入口 | 范围 |
| --- | --- |
| `npm run test:e2e:golden` | `tests/e2e/golden/`：黄金用户流程，只通过 DOM 和 `js/core/app_test_api.js` 访问应用。 |
| `npm run test:e2e` | Playwright 默认范围：`tests/e2e/` 下除 `release/` 外的全部，即黄金流程、样例指南、地图拖拽释放和控件画廊（画廊基线只有 win32）。 |
| `npm run test:e2e:pages-public-release-gate` | `tests/e2e/release/`，针对 `SCENARIO_FORGE_PAGES_URL` 指定的已发布站点；`:deployed` 变体默认指向线上 Pages。 |

TNO 严格数据合约用 `npm run verify:tno-strict-contracts`（一次输出 strict、coverage ledger、Atlantropa 三份报告），`npm run verify:tno-coverage-chain` 在它之后再跑极地覆盖和分块合约测试。

`dist/` 不签入。Pages 产物由 CI 用 `tools/build_pages_dist.py` 从源码构建，其中编辑器 JS 由 `tools/build_editor_bundle.mjs`（esbuild）打包到 `app/js/bundle/`；本地需要时运行 `npm run verify:pages-dist`。

地块源数据继续使用 JSON。发布时，`tools/runtime_json_packing.py` 在产物副本中执行以下处理。

- 缩放区间为 `[99, 99)` 的细片只有在全层 ID 覆盖和几何均与基础片一致时才移除。独有属性通过分片清单的 `detail_attributes` 保留。
- TNO 完成原有的绕向和坐标精度处理后，精细片可用基础片中的下标代表相同几何。加载器校验 `geometry_set_id` 和地块 ID 后共享坐标，属性和轮廓精度仍按各片独立处理。
- 当无损编码比压缩 JSON 更小时，基础政区或独立剧本拓扑使用 `.pgeom.gz`。两种格式都保存两张坐标表、弧长、坐标索引差值和其余 TopoJSON 字段。PGT1 使用微度整数。PGT2（`.v2.pgeom.gz`）记录格网原点和步长，按格网下标或千万分之一度整数编码。两种格式都只在还原值与原值完全相等时采用预测，否则保留双精度原值。旧清单使用的 `runtime_topology_url` 或分片 `url` 始终指向 PGT1。只有 PGT2 的坐标表更短且整包压缩后更小时，才额外发布 `political_topology_v2`，使用带内容摘要的独立 URL。分片预取、常规加载和独立剧本切换优先使用与原文件摘要和几何版本匹配的备选包。备选包不可用时回退到 PGT1。两份文件的存储成本需分别计入发布包，正常加载只下载一份。
- 独立剧本的 `source.runtime_topology_sha256` 保留原始几何版本，供人口和特殊区域图层匹配。发布校验使用 `runtime_topology_delivery_sha256` 检查 PGT1，使用备选描述中的 `base_sha256`、`sha256`、文件大小与头部版本检查 PGT2。解码时拒绝文件头与 URL 不匹配、环中弧引用越界的二进制文件。

读取发布资源时以剧本和分片清单中的 URL 为准。加载只含政区的完整绝对坐标拓扑（JSON、PGT1 或 PGT2）时，如果客户端支持展开，Worker 只传一份拓扑。主线程分批生成 GeoJSON，沿用原有绕向和面积计算规则。展开的地块与拓扑共享坐标点，编辑时应替换变动的几何，避免原地改写坐标。启动包、多图层拓扑和普通分片继续沿用各自的传输方式。

验证格式变更时，用同一份产物分别检查默认 Worker 路径与 `?startup_worker=0` 的主线程路径。

`tests/quarantine.json` 是 PR 上唯一的跳过清单，每一项都必须写明原因，修好或删掉后立即移除。每周运行（`weekly.yml`）用 `--with-slow` 额外运行慢测试，但仍跳过隔离项，只在出现新的破坏时报红；需要完整审计时手动用 `--all`（连隔离项一起跑）。

| 阶段 | 使用方式 |
| --- | --- |
| 编辑反馈 | 运行与改动最相关的测试文件；涉及 UI 行为时跑一个聚焦的浏览器检查。 |
| 提交前 | `npm test`。改了数据、构建或 Pages 入口时，加跑 `npm run verify:pages-dist`。 |
| 推送功能分支 | 在既有授权内推送，不需要额外的验证组合。 |
| PR 合并 | 以最终提交的 `PR Verify Required` 为准。 |
| 发布 | `main` 合并触发部署流程：构建一次产物，在这份产物上跑保存重开与 PNG 导出两条黄金流程，通过后上传并发布，最后确认线上地址可访问。CI、合并和线上成功分别确认。 |

## PR 中的检查

每个 PR 都运行同一组必需检查，不按改动路径分流。作业数量刻意保持很少：这个仓库每个作业光 checkout 就要约两分钟。

| Job | 内容 |
| --- | --- |
| `checks` | 构建一次 Pages 产物并做启动壳检查；Quick Fill 层级数据与审计、数据目录健康检查、Pages 源码引用检查；全部 Node 与 Python 单元测试。 |
| `golden` | 黄金用户流程（按内容分成 scenarios、editing、panels 三组，各 1 个 worker）：启动、5 个场景切换与填色、撤销重做、保存后重新打开、PNG 导出、性能预算，以及界面面板（`golden_ui_flows.spec.js`：外观页签、交通工作台、特殊区域、导出工作台图层、语言切换、检查器取色、命令面板）和首页流程。只通过 DOM 和 `js/core/app_test_api.js` 访问应用。 |
| `PR Verify Required` | 汇总以上 job，任一失败即失败；这是唯一的 required check。 |

另外有三个不属于 required check 的工作流：`data-verify.yml`（5 个场景的严格数据合约、交通清单校验、TNO 栅格发布阶段）只在 `data/`、构建器或政治栅格渲染文件变动时运行；`hgo-native.yml` 只在 `apps/hgo/` 变动时运行；`weekly.yml` 每周运行慢测试、其余浏览器 spec 和完整的 `data-verify`。三者都可以从 Actions 手动触发。CI 不测量性能。

交互性能（真实首帧、settled 后 30 s 长帧尾巴、拖拽中最长帧、缩放/平移 settled）用本地探针测量：先运行 `python tools/dev_server.py --port <端口>`，再运行 `MAPCREATOR_DEV_PORT=<端口> npm run perf:interaction -- --scenarios hoi4_1936 --runs 3`；`--url-query political_render_mode=vector` 之类的参数可以做对照。默认用真实 GPU，结果写到 `.runtime/reports/generated/perf-interaction/`。CI 用软件渲染，这几个指标的绝对值在 CI 上没有可比性，所以只在本地对照测量。

复测高分屏时可传入 CSS 视口和设备像素比。例如，`npm run perf:interaction -- --scenarios hoi4_1936,tno_1962 --viewport 1536x864 --device-scale-factor 1.25 --suite full --runs 3` 对应 1920×1080 的浏览器绘制区域。探针按设备像素比换算 Chromium 的模拟滚轮输入，确保各倍率下使用相同的 CSS 像素增量。报告在手势外记录资源用量，JSON 中的 `initialResources` 和每个样本的 `resources` 包含渲染实际采用的 `renderDpr`、已登记资源的估算字节数、启动以来的峰值与分类。位图和 GPU 纹理由应用估算，无法代表显卡驱动的实际占用。浏览器提供的 JS 堆读数可能经过取整，缺失时显示为 `—`。所有交互计时完成后，探针通过 Chromium 读取主页面 V8 堆，请求垃圾回收并再次读取，结果在 `endHeap` 中。该读数不包含独立工作线程和 GPU 纹理。这些数字的统计范围有重叠，不能相加。

首反馈超过或等于 100 ms 的操作会单列最慢的十次。用 `dispatchDelayMs` 查看从事件时间戳到页面捕获监听器的等待时间，用 `firstFeedbackFrame` 找出等待期间重叠最长的长动画帧。该帧的主要脚本可用于进一步排查，无法单凭重叠关系认定原因。

保存工作到功能分支无需先追平 `main`。准备合并时再 fetch 目标分支并确认最终提交的 required check；合并后的 Pages 发布独立验收。

界面文案统一在 `js/core/i18n_catalog.js` 中维护。`Object.freeze(` 后的对象须使用严格 JSON。修改现有文案时只改 `zh`、`en` 的值，保留键和调用点。
新增条目使用相同结构，占位符写作 `{name}`，英文复数用 `one` / `other` 对象。
编辑后运行 `npm run i18n:check` 校验文案，再运行 `python tools/translate_manager.py --ui-only` 同步 `data/locales.json` 的 UI 段。`npm run i18n:build` 执行相同的只读校验。
