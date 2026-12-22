# knitpack Studio

把编织图解（PDF 或图片）做成 **knitchart** App 能导入的 `.knitpack` 项目包。

- **网页**：在浏览器里打开图解，框出图块、标定格子、对上部件的行号，编辑每行做法，导出 `.knitpack`。纯静态网站，**文件不离开你的浏览器**（图解常是付费、有版权的）。
- **命令行**：同一套核心库的 `node` 命令行，给 AI agent 或脚本用：建工程、加图块、标定、写行、校验、导出。

当前是第 1 步：切块、标定、对行、导出。之后计划：第 2 步符号识别成逐针格子（`grid`），第 3 步从格子自动生成每行文字。模型已为这两步预留位置（`piece.grid`、`geometry.cellRect`、标定里的读向）。

## 快速开始

```sh
npm install
npm run dev        # 本地开发 http://localhost:5173
npm run build      # 生成 dist/，可直接放到 GitHub Pages 或任何静态托管
npm test
```

需要 Node 22.13+。命令行渲染页面用 `@napi-rs/canvas`（预编译，无需编译环境）。

## 网页用法

1. **打开 PDF / 图片**。滚轮缩放，空格或右键拖动平移（选择工具下左键拖也能平移）。
2. 左栏 **＋尺码**、**＋部件**（单尺码图解也建一个，如「均码」；圈织的部件单位选「圈」）。
3. **框选图块**（B）：拖一个矩形框住一块图解，可以把行号、标注一起框进去。新图块分配给当前选中的部件；一个部件可以有多块。
4. **标定格子**（C）：依次点格子区域的两个对角（最外圈格线的角）。然后在右栏填：
   - 针数、行数（这一块里画了几针、几行）；
   - **第 1 行在**：下 / 上 / 左 / 右。横放的图解（行是竖的，行号标在上下边）选左或右；
   - **图块第 1 行 = 部件第几行**：多块拼成一个部件时，用它把各块接到部件的行号上；
   - 读向（圈织每行从右往左；往返片织奇偶行相反）。
   页面上粉色是第 1 行，粉线是每 10 行（标的是部件行号），拖动绿色圆点可以微调角点，或直接改数字。「预览转正图」看转正后的效果，和原图的行号对一对。
5. 回到部件（左栏点部件），**按图块生成行**：每行一组，带原文出处；图块之前没画的行补「待填写」。改文字、标记（交叉 / 加减 / 关键），**合并相同**把相邻相同的行组合并。
6. 点行组 → 原图上高亮这一行（并自动跳页）；在图块上点格子 → 选中对应的行。↑↓ 换行。
7. **检查**、**导出 .knitpack**。导出前会按 App 的解析规则校验，不通过不导出。

工程自动保存在本机浏览器（IndexedDB）。**保存工程文件**会下载一个含原图的 `.knitstudio.json`，之后可用「打开工程」继续编辑；也可以直接打开一个 `.knitpack` 继续改（原有的图解图片、`grid`、`cable` 等字段会保留）。

### 导出的图解图片

App 每个部件只有一张图解图片（`piece.chart`），并按 `firstRowY`、`lastRowY` 线性插值来高亮当前行。所以导出时，每个部件的所有图块会被**转正（第 1 行在下）、按行等高缩放、拼成一张 JPEG**：

- 行号不重叠的图块上下接起来；
- 行号相同的图块并排放（例如圈织领肩的前片、袖、后片四块），App 高亮一行时横跨四块；
- 图片最长边限制在 `settings.maxSide`（默认 6000 像素），行高默认取原图分辨率下的行高（14–40 像素）。

部件里有 `grid`（逐针格子）时 App 显示 grid 而不是图片，校验会提示。

## 命令行（给 agent 的说明）

```sh
node cli/knitpack-studio.js <命令> [参数]      # 或 npx knitpack-studio …
```

所有命令把结果以 **JSON** 打到 stdout；出错写 stderr 并以非 0 退出（`validate` 不通过退出码 2）。工程文件是普通 JSON，原图用相对工程文件的 `path` 引用（不内嵌）。

**坐标**一律是「页面单位」：PDF 为点（pdf.js scale=1，A4 约 594×841），图片为像素。看图用 `render-page` 输出 PNG：加 `--ruler 10` 画出页面坐标网格，加 `--crop x,y,w,h --width 2000` 放大局部量角点。也可以直接给输出图上的像素坐标，再加 `--px-scale k`（`render-page` 返回的 `pxScale`），但要注意那时 crop 原点不会自动加回去。

部件参数 `--piece` 可以写 id、名字或 `尺码/名字`；图块写 id 或 label。

| 命令 | 作用 |
|---|---|
| `init <p.json> [--name] [--author] [--source] [--gauge] [--pdf f] [--image f]…` | 新建工程（可多个 `--image`） |
| `info <p.json>` | 工程概况：原图页数和页面尺寸、尺码、部件、图块及其行范围 |
| `set-meta <p.json> [--name] [--author] [--source] [--gauge] [--intro] [--id] [--include-pdf true\|false] [--pitch N] [--max-side N]` | 改作品信息和导出设置 |
| `add-source <p.json> <文件>` | 加一份原图 |
| `render-page <p.json> --page N --out x.png [--source S] [--crop x,y,w,h] [--width px] [--ruler 间距] [--blocks]` | 渲染页面（`--blocks` 画出已有图块和格子区域） |
| `size-add <p.json> --name 名 [--note]` | 加尺码 |
| `piece-add <p.json> --size 尺码 --name 名 [--unit 行\|圈] [--oled] [--same-as] [--note 说明]…` | 加部件 |
| `piece-set <p.json> --piece P [--name] [--unit] [--oled] [--same-as] [--note …]… [--notes-file f.json]` | 改部件 |
| `block-add <p.json> --page N --rect x,y,w,h [--piece P] [--label L] [--kind chart\|cover]` | 加图块；`cover` 导出为封面示意图 |
| `block-set <p.json> <图块> [--piece P\|none] [--label] [--rect] [--page]` | 改图块 |
| `block-calibrate <p.json> <图块> [--corners x0,y0,x1,y1] [--stitches N] [--rows N] [--row1 bottom\|top\|left\|right] [--direction rtl\|ltr\|alt-rtl\|alt-ltr] [--start N]` | 标定；只改给出的字段 |
| `block-preview <p.json> <图块> --out x.jpg [--no-grid]` | 转正后的图块，画上行框（第 1 行和每 10 行标部件行号）和针线：**用它核对标定** |
| `block-remove <p.json> <图块>` | 删除图块 |
| `rows-generate <p.json> --piece P [--overwrite] [--no-fill]` | 按图块生成行组 |
| `rows-list <p.json> --piece P` | 列出行组和问题 |
| `row-set <p.json> --piece P --from a [--to b] [--text] [--tags x,inc,key] [--page n] [--quote] [--orig]` | 设置一段行（自动切开重叠的旧行组） |
| `row-delete <p.json> --piece P --from a [--to b]` | 删除一段行 |
| `rows-import <p.json> --piece P --file rows.json [--replace]` | 批量写入行组 `[{from,to,text,tags,src?}]` |
| `rows-merge <p.json> --piece P` | 合并相邻相同的行组 |
| `chart-preview <p.json> --piece P --out x.jpg` | 导出用的拼合图解，画出 App 会高亮的每行中线 |
| `validate <p.json \| x.knitpack>` | 校验工程或包（按 App 的解析规则） |
| `export <p.json> --out x.knitpack [--no-pdf]` | 导出（先校验，不通过不写文件） |
| `import <x.knitpack> --out p.json` | 把包转成工程继续编辑（原版 PDF 存到工程旁边） |

### 推荐流程（agent）

```sh
K="node cli/knitpack-studio.js"
$K init work/p.json --name 我的毛衣 --author 作者 --pdf work/pattern.pdf
$K render-page work/p.json --page 2 --ruler 20 --out work/p2.png          # 看整页，找图块
$K render-page work/p.json --page 2 --crop 250,25,40,40 --width 1200 --ruler 1 --out work/c.png   # 放大量角点
$K size-add work/p.json --name 大码
$K piece-add work/p.json --size 大码 --name 领肩 --unit 圈
$K block-add work/p.json --page 2 --rect 5,27,283,450 --piece 领肩 --label 前片区域
$K block-calibrate work/p.json 前片区域 --corners 27.6,34.4,280.85,460.8 --rows 84 --stitches 120 --row1 left --direction rtl --start 5
$K block-preview work/p.json 前片区域 --out work/check.jpg               # 对照原图行号核对
$K rows-generate work/p.json --piece 领肩
$K row-set work/p.json --piece 领肩 --from 1 --to 4 --text "…" --tags key
$K chart-preview work/p.json --piece 领肩 --out work/chart.jpg
$K validate work/p.json
$K export work/p.json --out work/out.knitpack
```

量角点的技巧：格子的行宽 = 两个行号标注之间的距离 ÷ 行数差。先在格子最外侧找到第一行和最后一行的格线，再用行号标注验算（`block-preview` 里部件行号应和原图行号对齐）。

## 核心库

`src/core/` 无 DOM 依赖，网页和命令行共用：

| 文件 | 内容 |
|---|---|
| `model.js` | 工程模型（作品信息、原图、尺码、部件、图块、标定）和增删改 |
| `geometry.js` | 标定几何：行带、格子、点 → 行、转正旋转 |
| `rows.js` | 行组：切分、合并、按图块生成、连续性检查 |
| `compose.js` | 拼合部件图解（排版与绘制，像素操作经适配器） |
| `knitpack.js` | `.knitpack` 导出、导入、按 App 解析规则校验 |
| `raster.js` | 渲染适配器公共部分（pdf.js + 注入的 canvas） |

### .knitpack 格式要点（来自 App 的解析器）

- 必填：`format:"knitpack"`、`version`（1–3）、`name`、`author`、`gauge`、`images`（对象，没有图也要 `{}`）、`sizes`（非空，每个尺码的 `pieces` 非空）。
- 部件必填 `name`、`unit`、`notes`（数组）、`rows`；行组必填 `from`、`to`（整数）、`text`、`tags`（数组）；`src` 要有整数 `page`（从 1 起）和 `quote`。
- 图片和 PDF 是**标准 base64**（不带 `data:` 前缀）。
- `piece.chart = {image, firstRowNumber, firstRowY, lastRowY, rowCount}`：`image` 是 `images` 里的键；`firstRowY`/`lastRowY` 是第一行、最后一行中线相对图片高度的位置（0–1，第 1 行在下时 firstRowY > lastRowY）。
- `id` 修订时保持不变，App 据此把新包识别为更新并保留进度；部件也按名字对应。

## 隐私

网页没有后端，不发任何网络请求（除了加载网页本身）。原图只存在你的浏览器 IndexedDB 里；「新建」会清掉。

## 许可

MIT，见 [LICENSE](LICENSE)。
