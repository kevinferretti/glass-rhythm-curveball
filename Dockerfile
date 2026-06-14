FROM node:22-bookworm-slim AS deps

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

FROM deps AS build

COPY . .
RUN npm run build

FROM caddy:2-alpine AS web

COPY deploy/ovh/web.Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/dist /srv

EXPOSE 80

FROM deps AS server

ENV NODE_ENV=production
ENV PORT=8787

COPY . .

EXPOSE 8787

CMD ["npm", "run", "start"]
