# ---- build stage: install production deps ----
FROM node:26-alpine AS deps
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev --no-audit --no-fund 2>/dev/null || npm install --omit=dev --no-audit --no-fund

# ---- runtime stage ----
FROM node:26-alpine AS runtime
WORKDIR /app

# tini for proper signal handling (PID 1) + curl for the healthcheck
RUN apk add --no-cache tini curl \
    && addgroup -S app && adduser -S app -G app \
    && chown -R app:app /app

COPY --from=deps --chown=app:app /app/node_modules ./node_modules
COPY --chown=app:app package.json ./
COPY --chown=app:app src ./src
COPY --chown=app:app public ./public
COPY --chown=app:app config.json ./

USER app
ENV PORT=3000 NODE_ENV=production
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3000/api/stats > /dev/null || exit 1

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "src/server.js"]
