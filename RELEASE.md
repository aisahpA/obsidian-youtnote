# 发布操作手册（aisahpA/obsidian-youtnote fork）

本文件记录把 `dev` 分支发成 BRAT 可装的 GitHub Release 的完整操作。每一步都可单独执行、可回滚。
版本号当前定：**`2.1.1-dev.1`**（> 上游 2.1.0，避免 Obsidian 社区更新提示覆盖 fork）。

## 0. 前置状态（2026-12-12 实测）

| 项 | 状态 |
| --- | --- |
| fork 仓库 | `aisahpA/obsidian-youtnote`，public，parent 为 `khaldevmedia/obsidian-youtnote` |
| `gh` 登录 | 已登录 `aisahpA`，scopes 含 `repo`/`workflow` |
| 已有 tag / release | **无**（本仓库从未发过版） |
| 工作流 | `.github/workflows/release.yml`，tag 形如 `x.y.z` 或 `x.y.z-dev.N` 时触发：跑 `npm test` + `npm run build`，把 `main.js`/`styles.css`/`manifest.json` 挂到 release；tag 含 `-dev` 判为 prerelease |
| Pages | 已开启，源是 `main:/docs`（legacy build） |
| `manifest.json` / `package.json` | 仍为 `2.0.0`，发版前必须升 |
| dev 测试 | `npm test` 全绿（27 个测试文件 / 1119 例）；`npm run build` 成功 |

## A. 上游两个功能：不做（2026-12-12 决定）

上游 `develop` 上的「播放列表选择弹窗重做」和「批量 URL 导入」评审后决定**不合并、也不在本版重做**：需求偏小，一次挂十几个视频在侧栏里反而不好看。

当时写完的数据层已暂存（4 个模块 + 4 个测试文件 + `src/utils.ts` 的 `extractYouTubePlaylistId` 补丁）：

```bash
git stash list                 # 找 "wip: 播放列表导入/批量URL导入 数据层"
git stash apply stash@{0}      # 恢复（保留 stash 记录，用 pop 则删掉）
```

另有一份不受 stash 影响的备份：`.agents/wip-playlist-import-2026-12-12.patch`（`.agents/` 是 gitignored）。

将来若捡回来，别低估体量：弹窗 932 行、`YoutnoteView` 接线 283 行、样式 295 行，上游配套测试 2002 行。

## B. 改 README（英文，已定稿的方向）

发布前一次性改完，七处：

1. **开头加 fork 声明**：说明这是 fork、`dev` 上多了什么、当前版本 `2.1.1-dev.1`、用 BRAT 装。
2. **重写 `Installation`**：三条改为 ①本 fork 走 BRAT（`aisahpA/obsidian-youtnote`，BRAT 自动取含预发布的最高版本）②社区版（上游）③手动下载 fork 的 release 三个 asset。写明：**同一个 id `youtnote` 会互相覆盖、不用先卸载、装完别点 "Update all"**；回退官方版要删插件（`data.json` 会一起没）。
3. **重写 Error 153 一节**：iOS 改走自托管壳 `docs/ios-player-shell.html`，5 秒探测失败回退 Obsidian 内置只读壳（插件无法 API 暂停/定位，seek 退化为重载 iframe）。
4. **`Features` 补**：列表/卡片双布局（含每台设备各自记忆）、右键复制笔记为 Markdown、移动端全屏、全部展开/收起跟随搜索、播放中高亮。
5. **`Usage` 补**：布局切换按钮、右键菜单三项、全屏按钮、全部展开。
6. **`Settings Overview` 末尾加一句**：布局与全屏是笔记头部的视图控件，不是设置项。
7. **零碎**：L73 `Community Plugins (recommended once published)` → `Community plugin (upstream)`；`helpfull` → `helpful`；`lsit` → `list`。

**`Support My Work` 保留**，但加一行注明：donations go to the upstream author（`khaldevmedia`），不是这个 fork 的维护者。

`docs/error-153-ios.md` 暂不改（用户 2026-12-12 决定）。

## C. 升版本号

两处必须同时改，workflow 用 tag 名，Obsidian 用 manifest：

```bash
# manifest.json 与 package.json 的 "version" 都改成 2.1.1-dev.1
grep -n '"version"' manifest.json package.json
git add -A
git commit -m "chore(发布): 升版本到 2.1.1-dev.1，补充 fork 安装说明"
```

## D. 打 tag 并推送

tag 打在 **dev** 上（不打 main，见「注意事项」）：

```bash
git tag 2.1.1-dev.1
git push origin dev
git push origin 2.1.1-dev.1
```

推完 GitHub Actions 自动跑测试 + 构建 + 建 release，约 2–3 分钟。

## E. 把 iOS 壳页送进 main，触发 Pages

iOS 壳页固定在 `https://aisahpa.github.io/obsidian-youtnote/ios-player-shell.html`（写死在 `src/constants.ts:13`），而 Pages 只发布 `main:/docs`。**不修这步，iOS 上 5 秒后一定降级。**

```bash
git checkout main
git checkout dev -- docs/ios-player-shell.html
git commit -m "docs: 发布 iOS 播放壳页，供插件内固定地址引用"
git push origin main
```

等约 1 分钟后验证：

```bash
curl -sI https://aisahpa.github.io/obsidian-youtnote/ios-player-shell.html | head -1
# 期望：HTTP/2 200（改之前是 404）
```

## F. 验证清单

```bash
# release 与三个 asset
gh release view 2.1.1-dev.1 --repo aisahpA/obsidian-youtnote
curl -sI https://github.com/aisahpA/obsidian-youtnote/releases/download/2.1.1-dev.1/manifest.json | head -1
git show 2.1.1-dev.1:manifest.json | grep '"version"'   # 期望 2.1.1-dev.1
curl -sI https://github.com/aisahpA/obsidian-youtnote/releases/download/2.1.1-dev.1/main.js | head -1
```

手工验证（在一台已装官方版的 Obsidian 上，最能暴露问题）：

1. BRAT → Add Beta plugin → `aisahpA/obsidian-youtnote`，确认列表里版本显示 `2.1.1-dev.1`，且原有设置还在。
2. 打开一个 youtnote：列表/卡片切换、右键复制、全部展开、手机端全屏。
3. 新功能：Add video 里粘贴播放列表 URL、粘贴多行 URL。
4. iOS 上打开：不应出现 Error 153，也不应 5 秒后降级（降级表现是 seek 变卡、暂停按钮无效）。

## H. 排障记录（2026-12-12 首次发布实测）

1. **tag 推了但工作流不跑**：前两次 `git push origin 2.1.1-dev.1` 后 30 秒内 `actions/runs` 计数为 0（同一 tag 用临时探针验证过过滤器本身没问题）。删掉 tag 重推一次即触发。排查命令：

   ```bash
   gh api "repos/aisahpA/obsidian-youtnote/actions/workflows/450624644/runs" --jq '.total_count'
   ```

2. **工作流失败在 `Finalizing release: already_exists`**：如果先手动 `gh release create` 过同一 tag，工作流会先建 draft、再发布时撞车。修法是把该 tag 的**所有** release（含 draft）按 id 删干净再重推 tag：

   ```bash
   gh api "repos/aisahpA/obsidian-youtnote/releases?per_page=20" \
     --jq '.[] | select(.tag_name=="2.1.1-dev.1") | .id' \
     | xargs -n1 -I{} gh api -X DELETE "repos/aisahpA/obsidian-youtnote/releases/{}"
   ```

3. **release 正文是自动生成的**：workflow 用 `generate_release_notes: true`，正文只是提交列表。想要人工文案就发布后再覆盖：

   ```bash
   gh release edit 2.1.1-dev.1 --repo aisahpA/obsidian-youtnote --notes-file <文件>
   ```

4. **本机看日志**：`gh run view --log-failed` 会因 `~/.cache/gh` 不可写而失败，加环境变量绕过：`XDG_CACHE_HOME=/tmp/ghcache gh run view <run-id> --log-failed`。

5. 本次结果：release `2.1.1-dev.1`（prerelease，3 个 asset），Pages 壳页返回 200。

## G. 回滚

```bash
git tag -d 2.1.1-dev.1
git push origin :refs/tags/2.1.1-dev.1
gh release delete 2.1.1-dev.1 --repo aisahpA/obsidian-youtnote --yes
```

用户侧回退：删掉插件再从社区市场装回官方版（设置会丢，笔记不受影响）。

## 注意事项

- **两套更新通道互不相干**：BRAT 只查本 fork 的 releases（含预发布，取 semver 最高）；Obsidian 社区更新按 id `youtnote` 查官方列表。`2.1.1-dev.1` > 上游 `2.1.0`，所以上游发 2.1.0 时不会提示覆盖；但上游发 `2.1.1` 后会再次提示 —— 届时发 `2.1.2-dev.1` 即可。
- **tag 打 dev、main 只放壳页**：这样 `main` 继续跟上游对齐，将来合并 `develop` 少一层纠缠；打 tag 不要求提交在 main 上，workflow 会 checkout 该 tag。
- **每个 release 必须含三个 asset**：`main.js`、`styles.css`、`manifest.json`。workflow 用 `softprops/action-gh-release` 自动挂，漏了 BRAT 会装出空壳。
- **`npm run build` 产物不入库**：`main.js`、`styles.css` 在 `.gitignore` 里，只能靠 release asset 分发。
- 上游 `develop` 的 24 个提交里还有 copy-to-clipboard、caret-at-end、mobile-fullscreen 三处与本地实现重复，**不要**为了这两个功能顺带整分支合并。
