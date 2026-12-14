FROM node:24-bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm@10.26.1
WORKDIR /app
COPY . .
RUN chmod -R a+rX /app && pnpm install --frozen-lockfile
RUN DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build pnpm db:generate && pnpm --filter @exam/api build
RUN mkdir -p /var/lib/exam-uploads && chown node:node /var/lib/exam-uploads
WORKDIR /app/apps/api
ENV NODE_ENV=production
USER node
RUN node -e "require.resolve('prisma/build/index.js'); require.resolve('@prisma/client'); require('./dist/apps/api/src/main.js'); const fs=require('node:fs'); fs.accessSync('prisma/schema.prisma',fs.constants.R_OK); fs.accessSync('dist/apps/api/prisma/provision-production.js',fs.constants.R_OK)"
EXPOSE 4000
CMD ["node","dist/apps/api/src/main.js"]
