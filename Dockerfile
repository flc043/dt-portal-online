FROM node:22.21-slim

WORKDIR /app

# 僅複製執行所需檔案（零第三方相依，無須連線 npmjs.org）
COPY package.json ./
COPY server ./server
COPY public ./public

RUN mkdir -p /app/data && chown -R node:node /app

USER node

ENV HOST=0.0.0.0 \
    PORT=3000 \
    DB_PATH=/app/data/portal.sqlite \
    NODE_ENV=production

EXPOSE 3000

CMD ["node", "server/index.mjs"]
