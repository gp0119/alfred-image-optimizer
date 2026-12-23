# Image Optimizer (Alfred 6 UI)

基于 Node.js + [sharp](https://sharp.pixelplumbing.com/) 的本地图片压缩工具，支持 **PNG / JPG / WebP** 压缩与格式互转，使用 Alfred 6 原生 **Alfred UI Toolkit** 构建。

![Image Optimizer 预览](./assets/screenshot.png)

## 环境要求

- macOS
- Alfred 6（支持 Alfred UI Toolkit）
- Node.js 18+

## 安装

### 方式一：直接下载安装（推荐）

前往 [Releases](https://github.com/gp0119/alfred-image-optimizer/releases/latest) 下载 `alfred-image-optimizer.alfredworkflow`（已内置 macOS `arm64` / `x64` 所需的 `sharp` 依赖），双击即可导入 Alfred 直接使用。

### 方式二：源码软链接安装（适合开发调试）

将仓库克隆到本地、安装依赖，并软链接到 Alfred 的 workflows 目录：

```bash
git clone https://github.com/gp0119/alfred-image-optimizer.git
cd alfred-image-optimizer
npm install
ln -s "$(pwd)" "$HOME/Library/Application Support/Alfred/Alfred.alfredpreferences/workflows/alfred-image-optimizer"
```

## 触发方式

- **关键词**：输入 `imgopt`，仅在 Finder 位于前台且有活动窗口时自动读取当前目录，并勾选 Finder 中选中的图片（支持多选）。其他情况下打开空面板，可点击文件夹图标选择图片或目录。
- **Universal Action / File Action**：在 Finder 或 Alfred 中选中图片或文件夹，选择 `Compress Images (Image Optimizer)`。
- **Hotkey**：可在工作流中绑定自定义快捷键一键唤起。

在右侧勾选要压缩的图片，可多选。点击文件名只切换预览；筛选会保留勾选，保存和覆盖只处理勾选的压缩结果。

## 快捷键

- `⌘↩`：压缩勾选的图片（先压缩到临时目录，不影响原文件）
- `⌘E`：保存副本到 `compressed/` 子目录
- `⌘S`：覆盖原图，转换格式时另存到原目录（需确认）
- `⌘R`：重新读取 Finder 选中项 / 当前目录
- `⌘F`：筛选图片文件名
- `⌘,`：打开高级设置
- `⌘?`：打开快捷键与用法说明
- `↑` / `↓`：切换预览图片
- `⎋`：关闭窗口并自动清理临时文件
