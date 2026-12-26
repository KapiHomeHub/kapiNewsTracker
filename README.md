# News Tracker

一个面向强化学习工程师的资讯面板，汇总 RL 论文、技术博客、LLM 公司动态、公开模型，以及开源仓库的版本、提交和重要 PR。

## 日常使用

打开 [News Tracker](https://kapihomehub.github.io/kapiNewsTracker/) 即可阅读，无需登录。

- [公司追踪](https://kapihomehub.github.io/kapiNewsTracker/?view=companies&company=DeepSeek) 汇总 16 家公司与团队的动态。选择公司后可按类型筛选，也可直接关注。不同团队的来源覆盖范围不同。
- [重要 PR](https://kapihomehub.github.io/kapiNewsTracker/?view=pr) 可按仓库和改动类型筛选。关注仓库后，版本、提交和重要 PR 都会出现在关注列表中。
- 打开「管理关注」选择公司、仓库、研究方向，或填写用逗号分隔的自定义关键词。关键词在标题和摘要中匹配，忽略大小写。命中任一条件即进入[我的关注](https://kapihomehub.github.io/kapiNewsTracker/?view=following)，每条显示命中原因。
- 点击标题或论文的 arXiv、PDF、代码链接会标记已读。点击「已读」可以恢复未读。批量操作只处理当前已经列出的条目，折叠和未加载的内容保持原样。可撤销最近一次批量操作。
- 关注、收藏、已读记录只存于当前浏览器的 localStorage。同一浏览器的同站点标签页会同步。换设备前在「管理关注」导出 JSON，再在另一台设备导入。导入会合并去重，已有记录会保留。请自行保管备份，清除浏览器数据会清空本地记录。

## 启动

需要 Python 3.10 或更新版本，无需安装第三方依赖。从仓库根目录运行：

```sh
python tracker.py serve
```

在运行服务的机器上打开 `http://127.0.0.1:3000`。服务启动时刷新一次，之后默认每 6 小时刷新。可用 `--every 2` 改为每 2 小时，也可在界面点击「立即更新」。长期运行时请用进程管理器托管该命令。机器休眠或服务停止时不会采集。

也可以单独运行 `python tracker.py refresh`，由 cron 或其他任务调度器调用。使用外部调度时，给 Web 服务传入 `--every 0` 避免重复轮询。单次采集会写入所有成功来源，任一来源失败时返回非零退出码。面板「订阅源」会显示每个源的最近结果。默认数据库为 `data/tracker.sqlite3`，可通过 `KAPI_DB` 指定其他路径。收藏存于当前浏览器。

服务默认只监听环回地址。若使用隔离的云预览，可传入 `--host 0.0.0.0 --port 3000`，并通过平台的访问控制连接。应用自身没有登录系统。

## 订阅方式

在 [sources.json](sources.json) 中维护关注列表，或用 `KAPI_SOURCES` 指向独立配置。

- **论文**来自 arXiv 和 Hugging Face Daily Papers。默认按发表时间降序。「Daily Papers 点赞数」按最近采集的点赞数降序，同分按发表时间。仅见于 arXiv 的论文按 0 赞处理。同一论文按 arXiv ID 合并。
- **博客**按标题和摘要中的 RL 关键词筛选。**LLM 新闻**追踪 OpenAI、Google DeepMind、Google Gemini、Latent Space、Simon Willison 和 NVIDIA Developer，按模型、推理、智能体、训练等关键词筛选。两栏均按订阅源发布时间降序，缺少发布时间时用更新时间，无日期条目放最后。
- **开源仓库**按仓库分组，仓库间按最新动态时间排序，组内由新到旧。新增仓库可使用 GitHub Releases Atom 地址（例如 `https://github.com/owner/repo/releases.atom`），也可订阅指定分支的 Atom 提交流。
- **重要 PR** 在 GitHub 仓库配置上增加 `"pulls": true` 即可启用。按合并时间倒序展示。依据标题和标签识别兼容性变更、稳定性修复、性能优化、训练与推理修复、算法与框架支持，排除未合并、草稿、机器人和常见维护项。规则可能误判或漏选，详见 [engineering.py](engineering.py)。首次检查最近更新的 100 个已关闭 PR，只选近 30 天合并的条目。后续从上次成功时间向前重叠 15 分钟，最多检查 500 个已关闭 PR。超出窗口的记录可能遗漏。Actions 自动提供 GitHub 令牌，本机可设置 `TRACKER_GITHUB_TOKEN` 提升公开 API 额度。
- **公司与模型** 用 `company` 合并同一团队的来源。关联论文来自配置的 arXiv 编号、官方内容中的论文链接或作者机构名称匹配（可配置 `aliases`）。关联包括合作机构。模型源每次获取 15 个 Hugging Face 组织各自最新创建的 12 个公开模型，历史记录保留。时间取自仓库创建日期，可能早于正式发布。模型卡引用只在摘要展示。

论文以 arXiv DOI 匹配 OpenAlex，缺项时补查 DataCite。可查看作者机构和引用计数，按「索引引用数」降序排序，同分按发表时间，未查到的排在末尾。引用数字会标出索引来源，两家的收录口径不同。最近查询成功的元数据会缓存三天。

公开订阅源无需 API 密钥。若运行环境限制网络访问，请允许 `sources.json` 中启用源的域名及其重定向目标。论文元数据还需要访问 `api.openalex.org` 和 `api.datacite.org`。某个来源失败时，页面仍可浏览此前抓取的数据。

## GitHub Pages

仓库可用 GitHub Actions 构建和发布静态页面。启用仓库 **Settings → Pages → Source → GitHub Actions** 后，工作流会在推送至 `main` 时发布，也会每 6 小时重新采集并发布。可以从 Actions 手动运行「Publish News Tracker」。静态网页保留筛选、排序和浏览器收藏，采集由工作流统一完成。

本机可以执行 `python tracker.py refresh` 后运行 `python export_site.py _site` 生成静态页面。使用 `python -m http.server --directory _site 3001` 在本机预览。

## 精选与热度

首页从近 7 天选取最多 5 篇论文、3 个不同仓库的正式发布、3 个不同仓库的重要 PR 和 3 个不同来源的技术或公司动态。每栏优先展示命中关注的内容，同等条件下未读优先。公开网页以最新采集时间为时间基准。切换至论文页可以组合时间、研究方向、公司和搜索条件，复制当前链接即可分享筛选结果。搜索支持 arXiv 编号、已采集的作者和机构。

「今日热门」在近 7 天论文中排序，半衰期 1 天。「本周热门」在近 30 天中排序，半衰期 7 天。首页论文使用 3 天半衰期，匹配任一研究方向时权重翻倍。排序规则见 [ranking.js](static/ranking.js)。

- 计数先取 log(1+x)。基础分为 1 加上点赞、关联仓库 Star、索引引用数，权重依次为 2、1、0.5。增长分使用最近 7 天内最早可用的跨日快照，以 2、1、1 加权正增量。缺少信号不加分，跨引用索引不比较增长。总分随发表时间衰减。
- Daily Papers 提供点赞和部分论文的关联代码与 Star 数。采集器会回查最近 10 天内最多 50 篇已入选的论文。机构来自 arXiv 署名及 OpenAlex、DataCite 元数据。方向由标题与摘要关键词匹配。
- arXiv 每页 150 篇，首次回溯至少 7 天，后续从上次成功检查向前重叠 4 天。单次最多 20 页，分页异常时保留上次成功时间。对临时网络错误和格式异常会有限重试。
- Actions 保留 30 天 SQLite 备份，正常构建从最新备份恢复，缓存作为备用。两者均缺失时从公开 feed 恢复条目，历史增量重新累积。部分来源失败时会显示警告并保留历史数据；全部来源失败时停止发布。
- 运行回归检查使用 `python -m unittest discover -s tests` 和 `node --test tests/*.test.js`。
