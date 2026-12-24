---
name: 电策 ChargeMind
description: 城市充电投资决策平台 — 以浅色纸面承载可缩放 WebGL 城市模型与可追溯投资决策的工作台
colors:
  map-paper: "#edf2f8"
  map-land: "#dbe7f7"
  map-outline: "#6288c8"
  map-blue: "#2453ff"
  map-teal: "#0098b8"
  map-amber: "#ec941d"
  cobalt-action: "#1f4bff"
  ink-navy: "#0a1834"
  rail-night: "#071426"
  signal-lime: "#c8f169"
  station-amber: "#ffad36"
  grid-teal: "#00a889"
  atlas-mist: "#edf2f8"
  surface-white: "#ffffff"
  workspace-mist: "#f2f5f9"
  border-bluegray: "#dfe7f1"
  ink-primary: "#0b1930"
  ink-secondary: "#5f6f87"
typography:
  display:
    fontFamily: "ZCOOL QingKe HuangYou, Noto Sans SC Variable, Microsoft YaHei, sans-serif"
    fontSize: "clamp(3.35rem, 6.15vw, 5.9rem)"
    fontWeight: 400
    lineHeight: 1.02
    letterSpacing: "-0.02em"
  headline:
    fontFamily: "Noto Sans SC Variable, Noto Sans SC, Microsoft YaHei, sans-serif"
    fontSize: "1.75rem"
    fontWeight: 800
    lineHeight: 1.25
    letterSpacing: "-0.035em"
  title:
    fontFamily: "Noto Sans SC Variable, Noto Sans SC, Microsoft YaHei, sans-serif"
    fontSize: "0.97rem"
    fontWeight: 600
    lineHeight: 1.5
    letterSpacing: "-0.015em"
  body:
    fontFamily: "Noto Sans SC Variable, Noto Sans SC, PingFang SC, Microsoft YaHei, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.75
    letterSpacing: "0em"
  data:
    fontFamily: "Barlow Condensed, Bahnschrift, DIN Alternate, sans-serif"
    fontSize: "3.05rem"
    fontWeight: 600
    lineHeight: 0.95
    letterSpacing: "0.005em"
  label:
    fontFamily: "Noto Sans SC Variable, Noto Sans SC, Microsoft YaHei, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 600
    lineHeight: 1.5
    letterSpacing: "0.01em"
rounded:
  sm: "8px"
  md: "12px"
  lg: "16px"
  panel: "21px"
  hero: "24px"
  auth-card: "28px"
  pill: "999px"
spacing:
  micro: "8px"
  compact: "12px"
  base: "16px"
  section: "24px"
  workspace-page: "22px"
  auth-gutter: "clamp(24px, 4vw, 64px)"
components:
  button-primary:
    backgroundColor: "{colors.cobalt-action}"
    textColor: "{colors.surface-white}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    height: "40px"
    padding: "0 16px"
  button-primary-hover:
    backgroundColor: "#1439dd"
    textColor: "{colors.surface-white}"
    rounded: "{rounded.md}"
  button-outline:
    backgroundColor: "{colors.surface-white}"
    textColor: "{colors.ink-primary}"
    rounded: "{rounded.md}"
    height: "40px"
    padding: "0 16px"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "#3b4f6b"
    rounded: "{rounded.md}"
    height: "40px"
    padding: "0 16px"
  input:
    backgroundColor: "#f8fafd"
    textColor: "{colors.ink-primary}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    height: "40px"
    padding: "0 14px"
  input-auth:
    backgroundColor: "#f8fafd"
    textColor: "{colors.ink-primary}"
    typography: "{typography.body}"
    rounded: "13px"
    height: "50px"
    padding: "0 42px"
  card:
    backgroundColor: "{colors.surface-white}"
    textColor: "{colors.ink-primary}"
    rounded: "{rounded.lg}"
    padding: "0"
  sidebar-item-active:
    backgroundColor: "rgba(255,255,255,0.095)"
    textColor: "{colors.surface-white}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    height: "40px"
    padding: "0 10px"
  scene-mode-active:
    backgroundColor: "{colors.signal-lime}"
    textColor: "#071426"
    typography: "{typography.label}"
    rounded: "10px"
    height: "36px"
    padding: "8px 11px"
  scene-mode-idle:
    backgroundColor: "transparent"
    textColor: "#a8bad2"
    typography: "{typography.label}"
    rounded: "10px"
    height: "36px"
    padding: "8px 11px"
---

# Design System: 电策 ChargeMind

## Overview

**Creative North Star: "The Daylight Skyline Atlas / 日间天际图册"**

登录主视觉以用户提供的 WebGL 城市模型为起点，但已经不是参考 demo 的 1:1 复刻，而是电策自己的品牌首页场景：更远、更小的空中取景让城市成为完整画面；原始像素窗格换成更宽、更柔和的玻璃带与细水平线；高亮楼群改为电策钴蓝，绿地保持薄荷色，蓝色扫描圈、橙色候选楼、人流与实时阴影仍保留。左下角重新显示完整控制台：模式切换（供需底图 / 覆盖半径 / 六维评审）、图例、缩放和重置、示意读数与六维评分。交互比上一版升级：点击落点后镜头自动对焦；评审模式自动取景候选点与需求锚点，留出控制台安全区；所有模式都支持指针实时扫描；缩放带百分比读数；六维分值变化弹入；表单焦点仍会触发轻微的探针脉冲与涟漪，注册切换新地块，成功提交仍是镜头俯冲 + 圆形纸幕过渡。

登录页与工作台属于同一个日间、同一块雾蓝底、同一组钴蓝/青绿/琥珀语义色。桌面端为「左侧叙事与城市模型 / 右侧账号纸面」：品牌、大标题、可缩放城市与深色控制台在左，右侧只留悬浮的白色登录卡；管理员登录复用同一 `.cm-auth-shell` 与 `CurrentHero`，不再有自己的同心圆背景与居中排版。两列共享雾蓝纸面，没有黑白对切；深色只作登录页左下角的小仪器面。

**Key Characteristics:**

- 左侧主视觉是品牌化的日间微缩城市：规则街区、白模楼体、薄荷公园、穿行人群、钴蓝探针与橙色候选楼，带有实时阴影、雾化、升起动画、柔和玻璃带立面、指针高亮、点击涟漪和滚轮/按钮缩放。它取意于参考模型，但重新取景、重配材质与色彩、重新设计交互；模型是示意，不声称真实城市数据。
- 城市模型里的颜色是角色色：高亮楼群（蓝）、候选落点（橙）、公园绿地（绿）、人群/车流轨迹（灰）与服务半径圈；登录页不再显示图例或模式名，叙事靠城市本身与表单联动完成。
- 控制台与表单双通道：控制台驱动三种场景、缩放与评审交互；表单焦点只做小幅脉冲与涟漪，切到注册会让默认场景前往另一街区并升起橙色候选楼，成功后镜头俯冲并用圆形纸幕过渡到工作台。
- 自托管的站酷庆科黄油体只用于大标题；Noto Sans SC Variable 承担全部工作台文字；Barlow Condensed 只承担实测数字。
- 边线清楚、圆角克制、软偏移阴影；不使用毛玻璃卡片、渐变文字或霓虹泛光来冒充深度。
- 交互演示与真实业务数据严格分界：所有 3D 指标标注「示意数据」，业务看板保留全部口径说明。

## Colors

颜色从日间规划纸面与蓝白城市模型出发：雾蓝纸面承载城市与表单，钴蓝承担行动与需求信号，青绿承担公园与正向状态，琥珀承担候选点与高值标记。登录页不出现整面深色背景。

### Primary

- **Cobalt Action** (`#1f4bff`): 主按钮、链接、聚焦环和日间工作台的分析强调色。
- **Map Blue** (`#2453ff`) / **Map Teal** (`#0098b8`) / **Map Amber** (`#ec941d`): 城市模型里的高亮楼群（蓝）、服务半径与公园（青/绿）、候选楼与流动标记（橙），是数据的角色色而非写实材质色。
- **Map Paper** (`#edf2f8`): 登录页全域底色、WebGL 城市雾化背景与画布清屏色；点阵纸面只在表单列与空态可见。
- **Skyline Facade**: 塔楼以珠白 `#f2f8ff`、冰蓝 `#d2e3fd`、雾蓝 `#afcaf8` 到玻璃蓝 `#86a8ec` 的立面阶表示示意密度；窗格用低饱和钴蓝，楼顶冠部以琥珀 `#ec941d`、青绿 `#008f7a` 与钴蓝 `#2752e8` 区分需求强度。
- **Ink Navy** (`#0a1834`): 一级标题、卡片标题与主文字。不要用纯黑。
- **Rail Night** (`#071426`): 应用导航轨、登录页左下角互动控制台与总览开场带的深色基底。

### Secondary

- **Station Amber** (`#ffad36`): 带来源的提醒、数据代表性提示点、候选站点徽章以及地图中的高值需求峰。
- **Signal Lime** (`#c8f169`): 深色面上的唯一高饱和强调——当前场景、总览主动作、在线状态点；绝不在白底上承担正文文本。
- **Grid Teal** (`#00a889`): 就绪/成功、充电节点、正向状态；避免与钴蓝争夺主动作。

### Neutral

- **Atlas Mist** (`#edf2f8`): 登录页整页底色与日间工作区的冷雾底。
- **Workspace Mist** (`#f2f5f9`): 登录后工作区底色；其上叠加低对比点阵表示可测量空间。
- **Surface White** (`#ffffff`): 表单卡片、工作台卡片的阅读面。
- **Border Bluegray** (`#dfe7f1`): 卡片、表格、分隔线。
- **Ink Secondary** (`#5f6f87`): 说明、提示与次级标签；保持 ≥4.5:1 的正文对比度。

### Named Rules

**The Cartographic Restraint Rule.** 钴蓝只标记主动作、当前分析对象与焦点；一块界面里不让两种以上的高饱和色争抢「最重要」。

**The Signal Is Small Rule.** 信号青柠和站台琥珀只以点、胶囊、细环、单个数字或线端出现；要做大背景，就用墨蓝。

## Typography

**Display Font:** ZCOOL QingKe HuangYou（站酷庆科黄油体，自托管于 `@fontsource/zcool-qingke-huangyou`）
**Body Font:** Noto Sans SC Variable（自托管于 `@fontsource-variable/noto-sans-sc`；系统回退依次为 Noto Sans SC、PingFang SC、Microsoft YaHei）
**Data Font:** Barlow Condensed 600/700（自托管于 `@fontsource/barlow-condensed`）

**Character:** 黄色体的高挑、切角与节奏感承担品牌记忆点；思源黑体可变字重保证中文长文和小控件的稳定；窄体数字让指标像测量读数而不是营销口号。三种声音各有岗位，不互换。

### Hierarchy

- **Display** (400, `clamp(3.35rem, 6.15vw, 5.9rem)`, `1.02`): 只用于登录页主标题「每一个落点，都有依据。」；字距 `-0.02em`，移动端降至 `clamp(2.95rem, 13.2vw, 3.65rem)`。
- **Headline** (700–800, `1.75rem`, `1.25`): 登录卡片标题与总览标题区。总览开场标题同样使用黄油体，字号随开场带收敛。
- **Title** (600, `15.5–16px`, `1.5`): 卡片标题与弹层标题；字距 `-0.015em`。
- **Body** (400, `13.5–14px`, `1.75`): 表格、说明与表单；长说明控制在约 30em，避免跨屏长行。
- **Label** (500–600, `11.5–12.5px`, `0.01em`): 表单标签、分组标题、微状态；分组标签可用 `0.16em` 字距。
- **Data** (600, `34–49px`, `0.95`): 关键指标与 KPI 数值；可搭配 600 字重的窄体列标签。

### Named Rules

**The One Display Voice Rule.** 黄油体只用于品牌时刻与页面级大标题；卡片内小标题、表单标签、按钮、表格与面包屑全部回到 Noto Sans SC，绝不用展示字体凑层级。

**The Measured Numeral Rule.** 只有测量值、指标、计数与时间数字使用 Barlow Condensed；文字段中的普通数字沿用正文。

## Layout

登录页是同一片浅色纸面上的双栏工作区：桌面端两列 `minmax(0, 1fr) / minmax(420px, 39%)`，左侧是品牌、标题、副标题、品牌化城市画布与底部深色互动控制台，右侧是带由透明到白雾渐变的账号纸面与悬浮白卡。品牌在左列顶部；标题左对齐，「依据」使用钴蓝。管理员登录复用同一布局，只把右侧卡片内容替换为管理员密码表单。控制台包含图例、模式切换、缩小/重置/放大三个工具按钮、说明、六维评分（评审模式）、探测/候选读数与缩放百分比；手机端三个模式按钮压成一行。成功提交时使用固定定位的 `.cm-auth-transition` 圆形纸幕从表单侧（78% 58%）展开，显示品牌与「正在进入你的决策工作台」，约 1 秒后路由。≈1280px 以下两栏收窄到 `minmax(0, 1fr) / minmax(400px, 40%)`；≤980px 改为纵向，模型舞台在上、浅色表单纸面以 28px 圆角覆盖其上；≤640px 舞台高 682px。所有断点无横向溢出。

登录后的外壳使用左侧导航轨 + 顶部 64px 工具栏 + 独立滚动主区：展开轨 236px、收起 68px；主区为可扫描的浅色点阵底。页面的最大宽度为 1680px，工作区页边距 22px，普通卡片间距 16px。

总览开场带采用左侧标题/操作、右侧「可用性」雷达的非对称布局：中心显示数据是否足以研判（`quality.sufficient`），旁边与正文保留真实代表性等级与降级说明，不把中等或低代表性伪装成高。KPI 进入一整块带分隔的「决策底图」测量板，桌面六栏、≤1280px 三栏、手机两栏。数据质量卡在原始指标与说明之外列出代表性评为高的三个条件及当前值，并给出 `/cities` 扩容数据入口；500m 格网占用以市级行政边界内有效格网为分母（无边界缓存时回退设施外包框），不随供给采集范围变化而漂移。供给盘点卡显示按充电站地图分类码汇总的全市 POI 快照（非枪数、非实时可用）。其余工作台页面沿用流式栅格，不强制重排业务控件。

## Elevation & Depth

主要使用「色调分层 + 软偏移阴影」：白色卡片漂在浅蓝雾底上，阴影是大偏移、低不透明度的环境阴影，而非 0 偏移彩色泛光。墨蓝开场带通过点阵和圆环示意制造深度，不使用玻璃模糊。登录页的深度来自品牌化 WebGL2 城市渲染：实例化白模楼体、深度贴图软阴影、方向光与环境光、柔和玻璃带立面、楼体升起动画、蓝色探针灌色与扫描环、点状人群与车流、点击涟漪及注册场景的橙色候选楼；城市雾化背景与页面 `#edf2f8` 对齐。成功提交时城市镜头俯冲，圆形纸幕从右侧表单卡片展开覆盖页面。

### Shadow Vocabulary

- **card** (`0 1px 2px rgba(10,24,52,.03), 0 18px 40px -30px rgba(10,24,52,.28)`): 白色工作台卡片的默认层级。
- **auth-card** (`0 34px 78px -34px rgba(7,22,48,.32), 0 8px 24px -18px rgba(7,22,48,.16)`): 登录卡片，保证在浅色表单纸面上仍是唯一焦点。
- **console** (`0 32px 62px -28px rgba(7,20,38,.72), inset 0 1px 0 rgba(255,255,255,.06)`): 登录互动控制台；浅色登录页里的深色仪器面，用投影悬起。
- **action** (`0 18px 30px -20px rgba(31,75,255,.95)`): 主按钮按下沉投影表达可操作；hover 只抬升 1px。

## Shapes

基础圆角为 8/12/16px：标签 8px，按钮与导航项 12px，卡片 16px。登录互动控制台用 21px，认证卡片用 28px，手机端认证卡片收至 24px，让「仪器」与「票券」形成可辨别的轮廓差异。胶囊/状态标签为 999px。边线始终完整围合 1px，不使用单侧竖条伪装饰。

## Components

- **Primary Button / `Button`**：钴蓝实底、白字、40px 高（认证主按钮 52px）、12/13px 圆角；hover 转 `#1439dd`，focus-visible 为 2px 钴蓝环加 2px 留白，禁用降至 50% 不透明度且不响应指针。
- **Secondary Button**：白底完整 1px 蓝灰边，hover 才出现浅底与更深的边；用于次动作，不抢主按钮。
- **Input / `Input`**：40px 高（登录 50px），浅灰蓝底 `#f8fafd`，1px 边，hover 变白，focus 加 4px 钴蓝/12% 光环；错误态换暖红边并在字段下方给出带图标的 `role=alert` 说明。
- **Surface Card / `Card`**：白面 16px 圆角、完整边线和 card 层级阴影；标题 15.5–16px，描述 12px 次级墨色。卡片本身不嵌套卡片；内部重复行用 12px 的实底小行。
- **Brand City Console**：墨蓝 21px 面板包含「供需底图 / 覆盖半径 / 六维评审」三个 `aria-pressed` 胶囊、缩小 / 重置 / 放大三个工具按钮、当前模式的解释、六维示意分数（需求 / 覆盖 / 竞争 / 可达 / 商业 / 可行，数值变化弹入）与「探测 NN / 候选 NN / 缩放 NNN%」读数。六维评审的说明写明六项是什么以及点击后如何重算，避免只有术语。顶部有图例，底部有交互提示。升级点：点击落点镜头对焦，评审模式自动构图候选点、证据弧和需求锚点并留出控制台安全区，所有模式都支持指针实时扫描，缩放有百分比读数。
- **City Model Canvas / 品牌化可缩放城市模型**：由用户提供的 WebGL2 城市模型取意改造（`webgl-city-demo-main/city.js` → `city-demo-engine.ts`），不是逐像素复刻：登录取景改为更远更小的空中视角（demand 108 / coverage 238），高亮蓝改为电策钴蓝，窗格改为更宽更柔和的玻璃带，渲染超采样以减轻锯齿；23×23 街区的白模楼体、公园、行道人群与车流点，带深度贴图软阴影、雾化、升起动画与扫描蓝圈。注册场景使用另一街区并升起橙色候选楼。字段焦点只做锚点附近的小幅脉冲与涟漪，离开字段回到中央；提交中轻微推进，成功后镜头俯冲。城市为示意，不对应真实街区或深圳；`prefers-reduced-motion` 以静态单帧渲染并关闭过渡动画。
- **Auth Transition / `cm-auth-transition`**：登录/注册成功后的过渡层。圆形纸幕从账号纸面方向（78% 58%）展开至全屏，雾蓝纸面与 22px 点阵上显示自托管吉祥物、电策 CHARGE MIND 和「正在进入你的决策工作台」，下方细蓝线流动；普通模式约 0.95s 展开，路由等待约 1.05s；减少动态效果时纸幕直接出现、等待约 320ms。
- **Dashboard Opening Band**：墨蓝底上的城市标识、数据可用性（`sufficient`）与代表性徽章、开场标题、两枚实际路由动作，以及保留真实代表性等级与说明的雷达扇区。中心显示「较高/可用/不足」状态而不是把代表性等级做成巨大红色警告。
- **Metric Board**：一个整体卡片内的测量单元网格，用 1px 分隔而非六张独立卡片；每个单元是真实 `Link`，hover/focus 有统一响应。
- **Sidebar Rail**：墨蓝导航轨，active 用完整圆角底块与小青柠圆点，不用侧边色条；末端保留版本、数据来源与 GCJ-02 注记。

## Do's and Don'ts

### Do:

- **Do** 在展示 3D 演示数值、雷达示意或概率性内容时同时写明「示意」，并保留「非真实地图」「非收益/ROI」等口径边界。
- **Do** 区分「数据可用于研判」与「数据代表性高」；代表性低时明确说明需降级，并把提升阈值与扩容入口放在质量卡里，绝不改大写高。
- **Do** 让城市模型、表单联动与过渡继续服务充电选址语境；登录页不展示业务功能细节，让用户进入工作台自行了解；模型是通用示意城市，不声称深圳地理。
- **Do** 保留「示意」口径；城市楼宇、亮窗、人群、涟漪与注册橙楼是视觉叙事，不是真实楼高、入住率、租金、客流或需求强度读数。
- **Do** 让每个动作都落到真实可用的路由、表单或按钮；主按钮在总览中直接指向 `/site-selection` 与 `/ai-agent`。
- **Do** 用字重、字号与留白建立层级；把青柠只放进深色面，把钴蓝的一致含义留给行动与扫描。
- **Do** 延续 16px 卡片圆角、1px 完整边框与软偏移阴影；任何新页面先复用 `Card`、`Button`、`Input` 与一致的真实状态语义。

### Don't:

- **Don't** 把毛玻璃、渐变文字、霓虹泛光或六张同尺寸图标卡当成「高级感」。
- **Don't** 把「示意数据」改写成看起来真实的车流、订单、功率或 ROI 数字。
- **Don't** 用展示字体设置按钮、标签、表格或长段正文；也不要在任何页面添加无功能的 CTA、搜索或装饰性导航。
- **Don't** 在总览开场带用普通网格线背景、左侧色条、0 偏移阴影或用大标题替换可操作任务；也不要用「高」替换真实评估为低的代表性标签。
- **Don't** 把登录页做回黑白对切、深夜星空或没有建筑的空点阵；用户已指定使用提供的城市模型作为建筑与动画基准，不要再为「不用深圳地图」而削弱模型完整度。
