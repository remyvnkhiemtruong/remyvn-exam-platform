FROM node:24-bookworm-slim AS build
RUN npm install -g pnpm@10.26.1
WORKDIR /app
COPY . .
RUN chmod -R a+rX /app && pnpm install --frozen-lockfile
ARG API_INTERNAL_URL=http://api:4000
ENV API_INTERNAL_URL=${API_INTERNAL_URL}
ENV NEXT_TELEMETRY_DISABLED=1
RUN EXAM_BUILD_CPUS=1 NODE_OPTIONS=--max-old-space-size=1024 pnpm --filter @exam/web exec next build --webpack
WORKDIR /app/apps/web
ENV NODE_ENV=production
USER node
RUN node -e "require.resolve('next/dist/bin/next'); require('node:fs').accessSync('.next/BUILD_ID',4)"
EXPOSE 3000
CMD ["node","node_modules/next/dist/bin/next","start"]
