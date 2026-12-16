# 域名与 HTTPS 配置

## 域名

- 生产域名：`https://chargemind.lethehong.top`
- GitHub Website：`https://chargemind.lethehong.top`

## DNS 注意事项

`chargemind.lethehong.top` 当前是 CNAME 到 `lethehong.top`，而 `lethehong.top` 存在两条 A 记录：

- `43.164.0.215`（ChargeMind 后端 / Caddy）
- `101.42.158.132`（前端 nginx 入口，反代到 43.164.0.215:8080）

如果后续只保留一条 A 记录，建议直接指向 `43.164.0.215` 或 `101.42.158.132` 中实际承担入口的那台，避免 DNS 轮询导致入口不一致。

## 当前 TLS 拓扑

```text
浏览器
  ├─ 43.164.0.215:443  Caddy（自动 Let's Encrypt 证书）→ 127.0.0.1:8080
  └─ 101.42.158.132:443 nginx（同域证书）→ 43.164.0.215:8080
```

- 43 上 Caddy 配置追加：
  ```caddyfile
  chargemind.lethehong.top {
      reverse_proxy 127.0.0.1:8080
  }
  ```
- Caddy 自动向 Let's Encrypt 申请/续期证书。
- 101 上 nginx：
  - 80：ACME challenge 转发到 43:80，其余 301 到 HTTPS；
- 443：使用当前证书反代到 43.164.0.215:8080。
- 43 每日 03:15 运行 `/usr/local/sbin/sync-chargemind-cert.sh`，将 Caddy 证书同步到 101 并 reload nginx，保证 101 证书不会在 90 天后过期。

## 应用配置

生产 `.env` 已启用：

```dotenv
FORCE_HTTPS=true
COOKIE_SECURE=true
TRUST_PROXY=true
TRUST_PROXY_HOPS=1
ALLOW_INSECURE_DEFAULTS=false
```

效果：

- 纯 HTTP 请求被 308 重定向到 HTTPS；
- 会话 Cookie 带 `Secure`；
- 反向代理的头被信任用于 HTTPS 判断；
- 健康检查在 HTTPS 下返回 200。

## 验证

- `https://chargemind.lethehong.top/api/health` → 200，证书验证通过；
- `http://chargemind.lethehong.top/login` → 308 到 HTTPS；
- 登录响应 Cookie 带 `Secure`。
