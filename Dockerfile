# ChargeMind 生产镜像（多阶段构建）
# V2.1：补齐 public 目录、构建期内存上限、runner 阶段 tsconfig/src（种子脚本别名解析所需）
FROM node:22-alpine AS deps
WORKDIR /app
# 1.9G 内存级机器构建 Next.js 需要限制堆，避免 OOM
ENV NODE_OPTIONS=--max-old-space-size=1536
COPY package.json package-lock.json* ./
# V2.2 G1：只允许 npm ci（依赖必须可重现）；无 lockfile 或与 package.json 不一致时直接构建失败
# V2.3：显式 --include=dev —— 若宿主/CI 注入了 NODE_ENV=production，npm 会静默跳过 devDependencies，
#       导致构建期缺 typescript/tailwind、运行期缺 tsx 与 seed 所需依赖（实测踩过）。
RUN npm ci --include=dev --registry=https://registry.npmmirror.com

FROM node:22-alpine AS builder
WORKDIR /app
ENV NODE_OPTIONS=--max-old-space-size=1536
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# 仓库未跟踪空目录，prisma/seed 与入口脚本均不依赖 public，但 Next 构建产物可能引用
RUN mkdir -p /app/public
# NEXT_PUBLIC_ 变量在构建期注入（JSAPI Key 为前端公开变量，属官方设计）
ARG NEXT_PUBLIC_AMAP_JSAPI_KEY=""
ARG NEXT_PUBLIC_AMAP_SECURITY_CODE=""
ENV NEXT_PUBLIC_AMAP_JSAPI_KEY=$NEXT_PUBLIC_AMAP_JSAPI_KEY
ENV NEXT_PUBLIC_AMAP_SECURITY_CODE=$NEXT_PUBLIC_AMAP_SECURITY_CODE
# 构建期数据库仅用于生成 client，不实际连接
ENV DATABASE_URL="postgresql://placeholder:placeholder@localhost:5432/placeholder"
ENV CONFIG_ENCRYPTION_KEY="0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
RUN npx prisma generate && npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_OPTIONS=--max-old-space-size=1536
ENV NODE_ENV=production
COPY --from=builder /app/.next ./.next
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/public ./public
COPY --from=builder /app/next.config.mjs ./next.config.mjs
# entrypoint 用 tsx 执行 prisma/seed.ts，seed 通过 @/* 别名引用 src，故必须一并保留
COPY --from=builder /app/tsconfig.json ./tsconfig.json
COPY --from=builder /app/src ./src
# 验收脚本随镜像交付：unit-tests.ts / e2e-tests.mjs 可直接在容器内执行
COPY --from=builder /app/scripts ./scripts
COPY docker-entrypoint.sh ./docker-entrypoint.sh
# 兼容 Windows 检出带来的 CRLF，避免 shebang 失效；同时把运行目录交给非 root 用户
RUN sed -i 's/\r$//' ./docker-entrypoint.sh \
 && chmod +x ./docker-entrypoint.sh \
 && mkdir -p /app/.next/cache \
 && chown -R node:node /app
# V2.2 S6：以非 root 运行（node 镜像内置 uid/gid 1000）
USER node
EXPOSE 3000
ENTRYPOINT ["./docker-entrypoint.sh"]
