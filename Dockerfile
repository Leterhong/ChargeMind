# ChargeMind 生产镜像（多阶段构建）
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci --registry=https://registry.npmmirror.com || npm install --registry=https://registry.npmmirror.com

FROM node:22-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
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
ENV NODE_ENV=production
COPY --from=builder /app/.next ./.next
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/public ./public
COPY --from=builder /app/next.config.mjs ./next.config.mjs
COPY docker-entrypoint.sh ./docker-entrypoint.sh
RUN chmod +x ./docker-entrypoint.sh
EXPOSE 3000
ENTRYPOINT ["./docker-entrypoint.sh"]