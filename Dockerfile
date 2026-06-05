# Meridian Trading Desk — proxy + dashboard, single container.
# Node 24 so the built-in node:sqlite database works with no native build.
FROM node:24-slim
WORKDIR /app

# Install deps first (better layer caching)
COPY package.json ./
RUN npm install --omit=dev

# App code + the dashboard it serves
COPY server.js ./
COPY trading-site.html ./

# Defaults (override ANTHROPIC_API_KEY, APP_PASSWORD, DB_PATH at deploy time)
ENV PORT=8787
ENV DB_PATH=/data/meridian.db
EXPOSE 8787

CMD ["node", "server.js"]
