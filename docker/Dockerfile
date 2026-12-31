FROM node:22-alpine

WORKDIR /app
COPY . .
RUN node scripts/link-workspaces.mjs

EXPOSE 4310
ENV HOST=0.0.0.0
ENV PORT=4310
ENV STEELGATE_DB_PATH=/data/steelgate.db

VOLUME ["/data"]
CMD ["node", "--conditions=development", "apps/gateway/src/index.ts"]
