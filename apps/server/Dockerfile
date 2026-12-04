# Pacific Atlas shared campaign server. Build from the repository root:
#   docker build -f apps/server/Dockerfile -t pacific-atlas-server .
FROM node:24-slim AS build
WORKDIR /app
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile && pnpm --dir apps/server build

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production ATLAS_HOST=0.0.0.0 PORT=8787 ATLAS_ASSET_DIR=/app/apps/web/public
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/server/node_modules ./apps/server/node_modules
COPY --from=build /app/apps/server/package.json ./apps/server/package.json
COPY --from=build /app/apps/server/dist ./apps/server/dist
COPY --from=build /app/apps/server/migrations ./apps/server/migrations
COPY --from=build /app/apps/web/public/geography ./apps/web/public/geography
COPY --from=build /app/apps/web/public/terrain ./apps/web/public/terrain
WORKDIR /app/apps/server
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["sh", "-c", "node dist/index.js --migrate && node dist/index.js"]
