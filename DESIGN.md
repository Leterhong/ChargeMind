---
name: 电策 ChargeMind
description: 城市充电投资决策平台 — 以浅色纸面承载原创 Three.js 能量电场与可追溯投资决策的工作台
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

登录主视觉是电策原创的 Three.js「电场 / CHARGE REEF」，不再是城市模型或参考 demo 的改造：1,141 根六边形压电柱组成一座悬浮的能量礁盘，柱高表示需求热度；高亮柱群是电策钴蓝，生态柱是薄荷绿，候选/新站点与证据弧是琥珀色。场景完全由程序化几何、实例化渲染、自建几何高度场、光照阴影与相机控制器生成，不加载外部模型、贴图或参考城市引擎。左下角深色控制台保留模式切换（供需底图 / 覆盖半径 / 六维评审）、图例、缩放和重置、示意读数与六维评分；点击落点自动对焦，评审模式自动取景候选与需求锚点、证据弧留在控制台安全区上方，指针扫描以柱群中心吸附并实时高亮；表单焦点只做小幅脉冲，切到注册会让另一处空柱从地面升起成为琥珀色新站点，成功提交俯冲到选中柱群并用圆形纸幕进入工作台。

登录页与工作台属于同一个日间、同一块雾蓝底、同一组钴蓝/青绿/琥珀语义色。桌面端为「左侧叙事与能量电场 / 右侧账号纸面」：品牌、大标题、能量电场与深色控制台在左，右侧只留悬浮的白色登录卡；管理员登录复用同一 `.cm-auth-shell` 与 `CurrentHero`。两列共享雾蓝纸面，没有黑白对切；深色只作登录页左下角的小仪器面。

**Key Characteristics:**

- 左侧主视觉是原创的 Three.js 六边形压电柱电场：1,141 个实例柱、柔和高度场、薄荷生态柱、钴蓝扫描高亮、琥珀候选柱与上升新站点，伴随柔影、雾化与缓慢漂浮的微尘；指针扫过柱群时高亮只落在对应柱心。它不取意于参考城市引擎，模型与交互均为电策自建。
- 电场颜色是角色色：需求高亮柱（钴蓝）、生态绿柱（薄荷绿）、候选/新站点（琥珀）、证据弧与端点光环（橙金）、能量微尘（蓝/青/金）；控制台图例与模式说明使用这些新词。
- 控制台与表单双通道：控制台驱动三种视图、缩放与评审交互；表单焦点仅让探针脉冲，切到注册时另一处空柱从低柱升起并变成琥珀色，成功后镜头俯冲到选中的柱群并用圆形纸幕过渡到工作台。
- 自托管的站酷庆科黄油体只用于大标题；Noto Sans SC Variable 承担全部工作台文字；Barlow Condensed 只承担实测数字。
- 边线清楚、圆角克制、软偏移阴影；不使用毛玻璃卡片、渐变文字或霓虹泛光来冒充深度。
- 交互演示与真实业务数据严格分界：所有 3D 指标标注「示意数据」，业务看板保留全部口径说明。

## Colors

颜色从日间规划纸面与蓝白能量电场出发：雾蓝纸面承载电场与表单，钴蓝承担行动与需求高亮，青绿承担生态与正向状态，琥珀承担候选点、新站点与证据弧；登录页不出现整面深色背景。

### Primary

- **Cobalt Action** (`#1f4bff`): 主按钮、链接、聚焦环和日间工作台的分析强调色。
- **Map Blue** (`#2453ff`) / **Map Teal** (`#0098b8`) / **Map Amber** (`#ec941d`): 电场里的高亮柱群（蓝）、服务半径与生态柱（青/绿）、候选柱与证据弧（橙），是数据的角色色而非写实材质色。
- **Map Paper** (`#edf2f8`): 登录页全域底色、Three.js 场景的雾色与透明清屏；点阵纸面只在表单列、控制台图和空态可见。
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

登录页是同一片浅色纸面上的双栏工作区：桌面端两列 `minmax(0, 1fr) / minmax(420px, 39%)`，左侧是品牌、标题、副标题、原创能量电场画布与底部深色互动控制台，右侧是由透明到白雾渐变的账号纸面与悬浮白卡。品牌在左列顶部；标题左对齐，「依据」使用钴蓝；文案背后只在 `.cm-hero-copy::before` 放柔和局部纸雾，不会遮住画面其余部分。管理员登录复用同一布局，只把右侧卡片内容替换为管理员密码表单。控制台包含图例、模式切换、缩小/重置/放大三个工具按钮、说明、六维评分（评审模式）、探测/候选读数与缩放百分比；手机端三个模式按钮压成一行。成功提交时使用固定定位的 `.cm-auth-transition` 圆形纸幕从表单侧（78% 58%）展开，显示品牌与「正在进入你的决策工作台」，约 1 秒后路由。≈1280px 以下两栏收窄；≤980px 改为纵向，模型舞台在上、浅色表单纸面以 28px 圆角覆盖其上；≤640px 舞台高 682px。所有断点无横向溢出。

登录后的外壳使用左侧导航轨 + 顶部 64px 工具栏 + 独立滚动主区：展开轨 236px、收起 68px；主区为可扫描的浅色点阵底。页面的最大宽度为 1680px，工作区页边距 22px，普通卡片间距 16px。

总览开场带采用左侧标题/操作、右侧「可用性」雷达的非对称布局：中心显示数据是否足以研判（`quality.sufficient`），旁边与正文保留真实代表性等级与降级说明，不把中等或低代表性伪装成高。KPI 进入一整块带分隔的「决策底图」测量板，桌面六栏、≤1280px 三栏、手机两栏。数据质量卡在原始指标与说明之外列出代表性评为高的三个条件及当前值，并给出 `/cities` 扩容数据入口；500m 格网占用以市级行政边界内有效格网为分母（无边界缓存时回退设施外包框），不随供给采集范围变化而漂移。供给盘点卡显示按充电站地图分类码汇总的全市 POI 快照（非枪数、非实时可用）。其余工作台页面沿用流式栅格，不强制重排业务控件。

## Elevation & Depth

主要使用「色调分层 + 软偏移阴影」：白色卡片漂在浅蓝雾底上，阴影是大偏移、低不透明度的环境阴影，而非 0 偏移彩色泛光。墨蓝开场带通过点阵和圆环示意制造深度，不使用玻璃模糊。登录页的深度来自原创 Three.js 电场：实例化六边形压电柱、六边形瓷质底座、动态高度场、方向光与软阴影（PCFShadowMap）、环境光/冷暖轮廓光、微型能量微尘、扫描边界点阵、橙金证据弧及端点光环；渲染使用 NeutralToneMapping、超采样并在 `prefers-reduced-motion` 下静态渲染。雾色与页面 `#edf2f8` 对齐；成功提交时镜头俯冲，圆形纸幕从右侧表单卡片展开覆盖页面。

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
- **Charge Reef Canvas / 原创 Three.js 交互电场**：`charge-reef-engine.ts` 使用 Three.js r188 + WebGL，程序化生成 1,141 根六边形柱（轴向 hex 坐标、1,141 个实例化 `InstancedMesh`、柔和的 10 组高斯山丘 + 波状噪声高度场、生态绿柱、中心琥珀需求枢轴、可为注册升起的新站点）。每帧动态更新实例矩阵/实例颜色（探测半径内钴蓝高亮、柱体微升、水波扩散）、扫描边界点阵、橙金证据点阵弧与光环、微尘；每根柱的点击/悬停通过屏幕投影最近柱心拾取，`inside()` 返回圈内柱数。相机控制器支持轨道旋转、指针视差、缩放、重置、俯冲；渲染超采样（像素比 ≥1.35×，上限 2×）、真实阴影响应、PCFShadowMap、NeutralToneMapping；`prefers-reduced-motion` 下静态渲染并关闭动效。旧 `city-demo-engine.ts` 与参考模型源码已从项目删除。
- **Auth Transition / `cm-auth-transition`**：登录/注册成功后的过渡层。圆形纸幕从账号纸面方向（78% 58%）展开至全屏，雾蓝纸面与 22px 点阵上显示自托管吉祥物、电策 CHARGE MIND 和「正在进入你的决策工作台」，下方细蓝线流动；普通模式约 0.95s 展开，路由等待约 1.05s；减少动态效果时纸幕直接出现、等待约 320ms。
- **Dashboard Opening Band**：墨蓝底上的城市标识、数据可用性（`sufficient`）与代表性徽章、开场标题、两枚实际路由动作，以及保留真实代表性等级与说明的雷达扇区。中心显示「较高/可用/不足」状态而不是把代表性等级做成巨大红色警告。
- **Metric Board**：一个整体卡片内的测量单元网格，用 1px 分隔而非六张独立卡片；每个单元是真实 `Link`，hover/focus 有统一响应。
- **Sidebar Rail**：墨蓝导航轨，active 用完整圆角底块与小青柠圆点，不用侧边色条；末端保留版本、数据来源与 GCJ-02 注记。

## Do's and Don'ts

### Do:

- **Do** 在展示 3D 演示数值、雷达示意或概率性内容时同时写明「示意」，并保留「非真实地图」「非收益/ROI」等口径边界。
- **Do** 区分「数据可用于研判」与「数据代表性高」；代表性低时明确说明需降级，并把提升阈值与扩容入口放在质量卡里，绝不改大写高。
- **Do** 让原创能量电场、表单联动与过渡继续服务充电选址语境；登录页不展示业务功能细节，让用户进入工作台自行了解；电场是程序化示意场景，不声称真实城市地理或实时可用状态。
- **Do** 保留「示意」口径；柱高、高亮、微尘、涟漪、证据弧与注册新柱是视觉叙事，不是真实楼高、需求强度、租金或投资收益读数。
- **Do** 让每个动作都落到真实可用的路由、表单或按钮；主按钮在总览中直接指向 `/site-selection` 与 `/ai-agent`。
- **Do** 用字重、字号与留白建立层级；把青柠只放进深色面，把钴蓝的一致含义留给行动与扫描。
- **Do** 延续 16px 卡片圆角、1px 完整边框与软偏移阴影；任何新页面先复用 `Card`、`Button`、`Input` 与一致的真实状态语义。

### Don't:

- **Don't** 把毛玻璃、渐变文字、霓虹泛光或六张同尺寸图标卡当成「高级感」。
- **Don't** 把「示意数据」改写成看起来真实的车流、订单、功率或 ROI 数字。
- **Don't** 用展示字体设置按钮、标签、表格或长段正文；也不要在任何页面添加无功能的 CTA、搜索或装饰性导航。
- **Don't** 在总览开场带用普通网格线背景、左侧色条、0 偏移阴影或用大标题替换可操作任务；也不要用「高」替换真实评估为低的代表性标签。
- **Don't** 把原创能量电场做回白模城市或参考 demo 的复刻；保持六边形压电柱电场的独立视觉身份，不要再引入外部城市模型作为主视觉。
