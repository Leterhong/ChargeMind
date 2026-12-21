# 高德地图配置说明

高德有两类**不能混用**的 Key，用途完全不同。混用是最高频的故障来源。

> 适用于当前 `main` 分支。两类 Key 的环境变量含义、生产安全开关与 Docker 部署方式分别见 [环境变量与运行配置](environment.md) 和 [本地开发与部署指南](deploy-docker.md)。

---

## 一、两类 Key 对照

| | Web 服务（服务端） | Web 端 JS API（前端） |
|---|---|---|
| 变量 | `AMAP_WEBSERVICE_KEY` | `NEXT_PUBLIC_AMAP_JSAPI_KEY` + `NEXT_PUBLIC_AMAP_SECURITY_CODE` |
| 作用域 | 仅服务端，前端不可见 | 浏览器可见（官方设计） |
| 用途 | POI 检索 / 周边 / 逆地理 / 驾车路径 | 地图渲染、地图交互 |
| 用错的表现 | JSAPI Key 用在服务端 → `infocode: 10009`（类型不匹配） | 服务端 Key 用在前端 → 地图鉴权失败 |

**判断方法**：调用 `/v3/place/text` 若返回 `infocode=10009`，说明该 Key 是 JSAPI 类型，需去控制台申请「Web服务」类型 Key。

---

## 二、服务端 Web 服务 Key

配置位置：`.env` 的 `AMAP_WEBSERVICE_KEY`（部署时注入 compose，容器内为环境变量）。

调用链路（Key 全程不下发浏览器）：

```
页面 → /api/spatial/search | /api/spatial/nearby | /api/spatial/coverage | /api/agent/chat
     → src/services/amap-poi.ts（缓存 + 分页 + 去重 + ApiCallLog）
     → src/lib/http-client.ts（只查 A 记录、钉住 IPv4、重定向拒绝、超时/体积上限、网络重试）
     → https://restapi.amap.com
```

未配置时：接口返回 409 `NOT_CONFIGURED`，周边取数相关维度判为**不可评估**（不默认 0 分）。

### 网络注意事项（本次踩坑记录）

容器/云主机若无 IPv6 出口，Node 20+ 的 `autoSelectFamily`（Happy Eyeballs）会先连 AAAA 且长时间不回退，表现为 `fetch failed / cause=ETIMEDOUT`，而同环境 `wget`/`curl` 完全正常。
因此本项目**不使用 `fetch` 直连高德**，统一走 `http-client.ts`：

1. `dns.lookup(host, { all: true, family: 4 })` —— 只解析 A 记录；
2. 自定义 `lookup` 把连接钉在已选 IPv4 上（**Node 20 会以 `{all:true}` 调用，回调必须返回数组**）；
3. 不跟随 3xx、15s 超时、响应体上限 2MB、仅网络层错误重试 2 次。

---

## 三、前端 JS API Key（支持运行时配置）

### 3.1 构建期注入（可选）

compose build args：

```yaml
args:
  NEXT_PUBLIC_AMAP_JSAPI_KEY: ${NEXT_PUBLIC_AMAP_JSAPI_KEY:-}
  NEXT_PUBLIC_AMAP_SECURITY_CODE: ${NEXT_PUBLIC_AMAP_SECURITY_CODE:-}
```

限制：`NEXT_PUBLIC_` 变量在**构建期**固化，改动需重新构建镜像。

### 3.2 运行时配置（推荐）

设置页 →「高德 Web 端 JS API」卡片，或直接调接口：

```bash
# 写入（仅管理员）
curl -X POST http://<host>:8080/api/settings/amap \
  -H 'Content-Type: application/json' \
  -b "cm_sess=<cookie>" \
  -d '{"jsapiKey":"<Web端JSAPI Key>","securityCode":"<安全密钥>"}'

# 读取（返回 source: db / env / none）
curl -b "cm_sess=<cookie>" http://<host>:8080/api/settings/amap
```

实现要点：

- 存 `AppSetting` 键 `amap_jsapi`（JSON），**免重启生效**；
- 读取优先级：**数据库 > 环境变量**；
- 返回值带 `source` 字段，前端据此显示"当前生效来源"，避免"配了但没生效"的排查困难；
- 写入/清除均写 `AuditLog`（`amap_jsapi.update` / `.clear`），detail 不含 Key 明文；
- `/api/health` 会反映当前 JSAPI 配置来源，便于部署后一键确认。

### 3.3 安全密钥说明

2021-12 之后申请的 JSAPI Key 必须配套「安全密钥」，否则地图报鉴权失败。安全密钥在前端可见属官方既定模式；若要进一步保护，可在服务端做代理转发（本项目当前未做，属可选加固）。

---

## 四、验证清单

```bash
# 1. 服务端取数是否通（应返回 status=1 / infocode=10000）
sudo docker exec chargemind-web-1 node -e "console.log(process.env.AMAP_WEBSERVICE_KEY ? 'key已注入' : 'key缺失')"
curl -s -X POST http://127.0.0.1:8080/api/spatial/search \
  -H 'Content-Type: application/json' -b 'cm_sess=<cookie>' \
  -d '{"keywords":"停车场","city":"110108"}'

# 2. 取数审计（真实调用留痕）
sudo docker exec chargemind-db-1 psql -U chargemind -d chargemind \
  -c 'SELECT endpoint,status,infocode,"resultCount","durationMs" FROM "ApiCallLog" ORDER BY "createdAt" DESC LIMIT 5;'

# 3. JSAPI 配置来源
curl -s -b 'cm_sess=<cookie>' http://127.0.0.1:8080/api/settings/amap
```

## 五、常见错误对照

| 现象 | 原因 | 处理 |
|---|---|---|
| `infocode: 10009` | Key 类型不符（JSAPI 用在服务端） | 换「Web服务」类型 Key |
| `infocode: 10001` | Key 错误或已删除 | 核对 Key |
| `infocode: 10003` | 日配额超限 | 提升配额或降频（本项目有 24h 缓存） |
| `infocode: 10004` | 访问过于频繁（QPS） | 降并发；本项目每类默认 4 页串行 |
| `fetch failed / ETIMEDOUT` | IPv6 优先导致超时 | 已由 `http-client.ts` 规避；若仍出现，检查是否被改回 `fetch` |
| `ERR_INVALID_IP_ADDRESS` | 自定义 `lookup` 未处理 `{all:true}` | 回调需在 `all` 为真时返回数组 |
| 地图空白、控制台鉴权报错 | JSAPI Key/安全密钥缺失或不匹配 | 设置页填写，或构建期注入 |
