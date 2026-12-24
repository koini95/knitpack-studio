# knitpack Studio

把编织图解（PDF 或图片）做成 **knitchart** App 能导入的 `.knitpack` 项目包。

- **网页**：在浏览器里打开图解，框出图块、标定格子、对上部件的行号，编辑每行做法，导出 `.knitpack`。纯静态网站，**文件不离开你的浏览器**（图解常是付费、有版权的）。
- **命令行**：同一套核心库的 `node` 命令行，给 AI agent 或脚本用：建工程、加图块、标定、写行、校验、导出。
- **手染线预览**（顶部第二个标签，独立工具）：从绞线商品图推测织成平针片的**大概**样子，片织和圈织并排对比。和图解工程互不影响，也不进 `.knitpack`。

已完成：切块、标定、对行（第 1 步），符号识别成逐针格子 `grid`（第 2 步）。之后计划：从格子自动生成每行文字（第 3 步）。

## 快速开始

```sh
npm install
npm run dev        # 本地开发 http://localhost:5173
npm run build      # 生成 dist/，可直接放到 GitHub Pages 或任何静态托管
npm test
```

需要 Node 22.13+。命令行渲染页面用 `@napi-rs/canvas`（预编译，无需编译环境）。

## 网页用法

1. **打开 PDF / 图片**。滚轮缩放，空格或右键拖动平移。
2. 左栏加尺码、部件（单尺码写「均码」），部件选**片织（行）**或**圈织（圈）**。点尺码可改名、复制到新尺码、删除。
3. **框选图块**：拖框圈住一块图解，再点格子区域的两个对角。工具会**对齐格线**并数出针数、行数；第 1 行在哪边、从部件第几行开始、读向都在右栏随时可改。「看转正图」和原图行号对一对。
4. **图例**：点「图例取样」，在符号对照表里逐个框住符号，选它是什么针法。框松一点没关系，会自动收紧到格子边。表里没有的针法用「自定义针法」加。
5. 图块的「② 逐针格子」→ **识别符号**。红框是存疑的格子，按符号分组列出小图：整组「都对」或「都改成…」，点小图跳到那一格单独改。
   - 选符号后在图上**涂**，或**框一片**（图形外的斜边）。按键就是符号代码（`k` `p` `O` `/` `\` …，`Del` = 图形外），Ctrl+Z 撤销。
   - 「整行替换」按行号范围换符号；「设为样本」把图里的格子加进图例，再识别更准；人工改过的格子重新识别时保留。
   - 「识别结果」只画识别出的符号，朝向和原图一样，来回切换最容易看出差别。
6. 回到部件：并排的图块用 ‹ › 排成图上从左到右的顺序；**针数核对**列出和加减针对不上的行（引返、另挑针目的行点「没错」）；引返的几行可单独设成往返织。
7. **按图块生成**每行做法、改文字，**导出 .knitpack**。导出前按 App 的解析规则校验，不通过不导出。

工程自动保存在本机浏览器（IndexedDB）。**保存工程文件**会下载一个含原图的 `.knitstudio.json`，之后可用「打开工程」继续编辑；也可以直接打开一个 `.knitpack` 继续改（原有的图解图片、`grid`、`cable` 等字段会保留）。

### 导出的图解图片

App 每个部件只有一张图解图片（`piece.chart`），并按 `firstRowY`、`lastRowY` 线性插值来高亮当前行。所以导出时，每个部件的所有图块会被**转正（第 1 行在下）、按行等高缩放、拼成一张 JPEG**：

- 行号不重叠的图块上下接起来；
- 行号相同的图块并排放（例如圈织领肩的前片、袖、后片四块），App 高亮一行时横跨四块；
- 图片最长边限制在 `settings.maxSide`（默认 6000 像素），行高默认取原图分辨率下的行高（14–40 像素）。

### 逐针格子（grid）

- 部件的图块都有格子时写出 `piece.grid = {width, rows, sides, zones?}`：`rows[0]` 是第 1 行，字符从图的左边到右边；`sides` 每行一个 `R`（正面）/`W`（反面）/`N`（圈织）；并排的图块写成 `zones` 分区。
- **grid 和图片都会写**。App 有 grid 就显示逐针图（`CounterView.activeChart`），图片只在「对齐图解」里看得到。想让 App 显示原图，把部件的「App 里显示」设为「原图」，就不写 grid。
- 代码表见 `src/core/codes.js`（或命令 `codes`），与 App 的 `GridChart` 相同。App 还没有、这里**提议新增**的：

| 代码 | 针法 | 占格 | 针数变化 |
|---|---|---|---|
| `C` | 右上1针与2针交叉 | 3 | 0 |
| `c` | 左上1针与2针交叉 | 3 | 0 |
| `V` | 有结的滑针 | 1 | 0 |
| `^` | 中上3并1 | 1 | −2 |
| `e` | 卷针加针（图例没写方向时；有方向用 `a` / `b`） | 1 | +1 |

App 遇到不认识的代码不会出错：画成空格子、不进图例、照样计入针数。导出和校验时会提醒。

### 识别是怎么做的

全部在本机用 canvas 像素比较（`src/core/recognize.js`）。每格转正、归一成 16×16，去掉贴边的格线；浅灰水印比墨迹亮，按阈值排除，色块和浓水印按格内底色再压一次阈值。没有格线围着的是图形外；没有墨迹的按底色找下针或色块加针；有墨迹的和样本做归一化相关，红黑不同扣分；占多格的符号整段比较。先用图例认一遍，再用本图把握高的格子当模板认第二遍。

## 分步打包（给低档模型）

从图解直接打包用 `node cli/pack.js start <空文件夹> <图解文件...>`，脚本分步出题、模型看图填答案，认不准时停下列出问题。操作说明见 [skills/knitpack-pack/SKILL.md](skills/knitpack-pack/SKILL.md)。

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
| `block-snap <p.json> <图块>… \| --piece P` | 标定吸到格线上，数出针数、行数 |
| `blocks-order <p.json> --piece P --order 图块,图块…` | 并排图块在图上从左到右的顺序 |
| `codes` / `code-add <p.json> --code 字符 --name 名 [--delta n] [--span n]` | 列出 / 自定义针法代码 |
| `legend-add <p.json> --code 代码 --page N --rect x,y,w,h [--rot]` | 从图例加样本；或 `--block B --row k --col c` 用图里的格子 |
| `legend-list` / `legend-remove <p.json> <样本id>` | 看 / 删样本 |
| `recognize <p.json> <图块>… \| --piece P [--reset]` | 识别；人工改过的格子保留 |
| `cells-uncertain <p.json> <图块> [--sure 6] [--limit]` | 存疑格子，按把握从低到高 |
| `cells-sheet <p.json> <图块> --out x.png [--code] [--all] [--limit]` | 存疑格子拼成一张小图表，**看这张图来判断** |
| `cells-show` / `cells-set` / `cells-replace` / `cells-import` / `cells-confirm` | 看、改格子，整行替换，批量写入，认可存疑格子 |
| `counts <p.json> --piece P [--all]`、`counts-accept … --rows 1,2,5-8` | 逐行针数核对；认可对不上但没错的行 |
| `row-sides <p.json> --piece P --from a --to b --side R\|W\|N\|alt\|auto` | 指定几行的正反面（引返） |
| `piece-show <p.json> --piece P --mode grid\|image` | App 里显示逐针格子还是原图 |
| `grid-preview <p.json> --piece P --out x.png [--from] [--to] [--cell]` | 画出部件的逐针图 |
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

识别成逐针格子（接在 `block-calibrate` 后面）：

```sh
$K block-snap work/p.json 前片区域                                          # 先对齐格线，针数数错会整片错位
$K legend-add work/p.json --page 1 --rect 435,472,18,16 --code 下针
$K legend-add work/p.json --page 1 --rect 435,540,18,16 --code 左上2并1
$K recognize work/p.json --piece 领肩
$K cells-sheet work/p.json 前片区域 --out work/u.png                        # 看图，改错的，再 cells-confirm
$K cells-set work/p.json 前片区域 --row 1 --col 53 --code space
$K counts work/p.json --piece 领肩                                          # 对不上的行多半有认错的格子
```

`--row` 是图块第几行，`--col` 是转正后从左数第几格，都从 1 起。代码可以写字符或中文名；Windows 的 Git Bash 会把单独的 `/` 改成路径，写「左上2并1」就行。PDF 页面渲染一次后缓存在系统临时目录 `knitpack-studio-pages`，`KNITPACK_NO_CACHE=1` 关掉。

量角点的技巧：格子的行宽 = 两个行号标注之间的距离 ÷ 行数差。先在格子最外侧找到第一行和最后一行的格线，再用行号标注验算（`block-preview` 里部件行号应和原图行号对齐）。

## 手染线预览

顶部标签切到「手染线预览」。第一次切过去时才加载（`yarn.html`，放在 iframe 里），不影响 Studio 打开速度；来回切换两边的内容都保留。地址加 `#yarn` 直接打开这个标签。

1. 上传绞线照片（或点合成示例）。自动识别线区域；不可靠时会提示**在每束线上拖一个框**，程序自己找边缘、去掉纸标签。
2. 右边是**演示织片 x 针 × y 行**（默认 60 × 60，范围 10–300）：x 是每行 / 每圈的真实针数，决定颜色怎么排；旁边按密度显示实际尺寸。每针按密度的宽高比画，整片等比缩放、不拉伸。
3. 「换一种可能」看另一种颜色排列；「导出 PNG」。密度、绞长、手动实测段长等在「高级设置」。

这是**大概效果，仅供参考**：颜色目前比照片偏淡；颜色顺序、段长从拧着的绞线上看不出来，色柱（pooling）的具体位置无法预知。

代码在 `src/yarn/`：`core/*.js` 是算法（无 DOM 依赖，UMD 写法，浏览器里挂 `globalThis.YarnCore`，Node 里 `require`；目录里的 `package.json` 声明它们是 CommonJS），`app.js` 是界面，`entry.mjs` 按顺序加载。测试 `test/yarn.test.js` 只用合成示例。

## 核心库

`src/core/` 无 DOM 依赖，网页和命令行共用：

| 文件 | 内容 |
|---|---|
| `model.js` | 工程模型（作品信息、原图、尺码、部件、图块、标定）和增删改 |
| `geometry.js` | 标定几何：行带、格子、点 → 行、转正旋转 |
| `rows.js` | 行组：切分、合并、按图块生成、连续性检查 |
| `compose.js` | 拼合部件图解（排版与绘制，像素操作经适配器） |
| `codes.js`、`glyph.js` | 针法代码表；符号画法 |
| `raster-read.js`、`recognize.js` | 墨迹、格线检测；图例样本与识别 |
| `grid.js` | 图块格子的修改、部件合成、针数核对 |
| `knitpack.js` | `.knitpack` 导出、导入、按 App 解析规则校验 |
| `raster.js` | 渲染适配器公共部分（pdf.js + 注入的 canvas） |

### .knitpack 格式要点（来自 App 的解析器）

- 必填：`format:"knitpack"`、`version`（1–3）、`name`、`author`、`gauge`、`images`（对象，没有图也要 `{}`）、`sizes`（非空，每个尺码的 `pieces` 非空）。
- 部件必填 `name`、`unit`、`notes`（数组）、`rows`；行组必填 `from`、`to`（整数）、`text`、`tags`（数组）；`src` 要有整数 `page`（从 1 起）和 `quote`。
- 图片和 PDF 是**标准 base64**（不带 `data:` 前缀）。
- `piece.chart = {image, firstRowNumber, firstRowY, lastRowY, rowCount}`：`image` 是 `images` 里的键；`firstRowY`/`lastRowY` 是第一行、最后一行中线相对图片高度的位置（0–1，第 1 行在下时 firstRowY > lastRowY）。
- `id` 修订时保持不变，App 据此把新包识别为更新并保留进度；部件也按名字对应。

## 隐私

网页没有后端，不发任何网络请求（除了加载网页本身）。原图只存在你的浏览器 IndexedDB 里；「新建」会清掉。手染线预览的照片只在内存里处理，不保存、不上传。

## 许可

MIT，见 [LICENSE](LICENSE)。
