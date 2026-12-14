# 交互性能测量

先运行 `python tools/dev_server.py --port 8810`，再在另一个终端使用以下命令。已有打包版本也可以通过 `--base-url` 指定提供 `/app/` 的本地服务。探针只在新建的浏览器上下文内编辑地图，每轮结束就关闭该上下文。

```sh
npm run perf:interaction -- --suite full --scenarios hoi4_1939,tno_1962 --warmups 1 --runs 5 --clicks 30
npm run perf:interaction -- --suite full --scenarios hoi4_1939,tno_1962 --warmups 1 --runs 5 --clicks 30 --url-query political_render_mode=vector
```

默认的 `basic` 仍测启动、长动画帧、三次缩放和平移。完整模式以两个全球剧本为主，在相同机器、浏览器、画布、像素比、负载及实际后端下交错运行基线与候选。保留每次生成的 JSON。每轮开局关闭向导和介绍卡，按 0 回到全图。预热轮只保留原始记录。

- 围绕欧洲做 2.8 → 2.45 → 2.8 的对照，再做 2.8 → 3.2 → 2.8。各轨迹分别等待稳定及在 settling 阶段反向。TNO 的政治层在 3 附近切换细节，HOI4 1939 用作粗片对照。另有 12 次连续滚轮。
- 点选轮换三个陆地点，记录悬停命中的地块 ID，并将首次点选和后续点选分开。框选、512 段椭圆套索记录选中 ID 和顺序。画笔记录颜色变更和撤销历史增量。对比不同版本时一并核对输出的 ID 和顺序。
- `hitMs` 从点击事件时间戳计到命中路径解析完毕。`firstFeedbackMs` 取动画回调首次观察到视口变化、有效 SVG 轮廓或画笔首像素标记的时间。`sidebarMs` 等到检查器显示对应国家。`releaseToSelectionMs` 从抬起指针计到选区高亮。`settledMs` 从最后输入计到就绪检查通过，包含反馈等待和最多约一个轮询间隔的采样误差，主线程繁忙时误差可更大。
- `frameGapsMs` 来自动作期间连续动画回调，`presentationGapsMs` 仅统计实际发生视口变化的回调。两者都是浏览器观测值，不能证明显示器已完成扫描。报告汇总各有效样本的原始间隔，比例为 0 到 1。拖拽的最长 LoAF 只统计浏览器上报的长动画帧。
- `ledgers` 区分提交的帧与沿用旧像素的帧。`metrics` 包含本次动作产生的精绘分项、细片下载、合并和可见时间。没有新记录时返回 null。浏览器合并滚轮输入时，可能只有最后一个事件能关联到视口更新。
- 查看 `runs[].error`、`pageErrors`、`invalid` 和逐动作的 `invalid`。剧本不符、页面异常、意外后端降级、缺少必要反馈或结果不符会令命令返回非零。失败轮或页面错误不进入统计，单项无效时排除对应动作。早期启动失败或超时见单独的失败轮记录。

## 在 GitHub Actions 复测

在 Actions 里手动运行 Interaction measurements 并选择 vector 或 auto，也可以推送到 `perf/interaction/**` 分支触发一次 vector 采样。任务使用 Chromium 软件渲染，两个世界剧本各跑一轮，保存 14 天的原始数据和服务日志。它独立于 PR 必需检查。单轮适合发现漏测和行为变化，不能用来推断桌面帧率提升。严谨比较仍按上面的预热和多轮配对方式进行。

点击优先使用与浏览器事件相同的单调时钟。旧版时间戳会减去页面时间原点并检查是否在采样区间内。画笔的 `feedbackSource` 标明首像素记录或实际绘制了地块的预览覆盖层，只有颜色状态变化不算反馈。`selectionQueryMs` 单独记录矩形或套索的几何查询耗时，完整选区延迟仍看 `releaseToSelectionMs`。查询返回的地块数可能大于应用选区上限后的最终数量。

画笔轨迹可能同时经过水面和陆地。首反馈计到本笔首次绘制陆地预览，`editedIds` 和 `editedWaterIds` 分开列出最终改色的陆地与水域。查看 `longFrames` 定位笔画期间开始的长动画帧，并结合 `metrics.drawScenarioWaterFillLayer` 查看该次操作最新一轮水面绘制、路径生成及缓存预算。该项不是所有水面绘制累加的耗时。
