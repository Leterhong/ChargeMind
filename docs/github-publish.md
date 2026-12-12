# 把 ChargeMind 提交到 GitHub

仓库已在本地完成 `git init + commit`（分支 `main`，101 个文件，含完整源码/Prisma/文档/Docker 部署套件；**不含任何 Key 与 .env**，已扫描核实）。

## 方式一：使用 git bundle（推荐，保留提交历史）

下载 `ChargeMind_github仓库.bundle` 后：

```bash
# 1. 从 bundle 恢复完整仓库
git clone -b main ChargeMind_github仓库.bundle chargemind
cd chargemind

# 2. 在 GitHub 网页上新建空仓库（不要勾选 README/LICENSE 初始化），如 chargemind

# 3. 关联并推送（二选一）
# HTTPS + Personal Access Token（GitHub → Settings → Developer settings → Tokens，勾选 repo 权限）
git remote add origin https://github.com/你的用户名/chargemind.git
git push -u origin main
# 提示输入密码时粘贴 Token（不是账号密码）

# 或 SSH（已配好 SSH Key 时）
git remote add origin git@github.com:你的用户名/chargemind.git
git push -u origin main
```

## 方式二：使用工程 zip（不保留 git 历史）

下载部署版工程 zip 解压后：

```bash
cd chargemind
git init -b main
git add -A
git commit -m "ChargeMind V2 初始提交"
git remote add origin https://github.com/你的用户名/chargemind.git
git push -u origin main
```

## 推送前安全检查（已代做，可复核）

```bash
# 确认无敏感文件入库
git ls-files | grep -E "^\.env$"        # 应为空（.env.example 是模板，安全）
grep -r "你的真实Key前8位" --include="*.ts" src/   # 应为空
```

## 让我代推（可选）

如果希望我直接推送：请提供 **仓库地址 + 具有 repo 权限的 Personal Access Token**。
安全提示：Token 属敏感凭证，建议使用**仅限该仓库、短有效期**的 fine-grained token，用完即撤销；我不会将 Token 写入任何文件或日志。

## GitHub Pages 说明

本项目为 Next.js 全栈应用（API Routes + PostgreSQL），**不能直接跑在 GitHub Pages**（纯静态托管）。
- 仓库链接可作为赛事「GitHub 仓库 + README」提交材料；
- 在线演示地址仍需按 `docs/deploy-docker.md` 部署到云服务器（或 Vercel/Railway + 托管 PG）。