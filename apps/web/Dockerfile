# Фронт в контейнере — только продовая сборка. В разработке он запускается
# снаружи (pnpm dev): горячая перезагрузка через докер медленнее и ломается.
FROM node:22-alpine AS build

RUN corepack enable
WORKDIR /repo

# Ключи попадают в бандл и видны каждому, кто откроет страницу. Это принято
# сознательно до тех пор, пока фронт считает Снимок сам; после переключения
# на бэковый Снимок оба ключа останутся только на сервере.
ARG VITE_COINGECKO_API_KEY=""
ARG VITE_TONCENTER_API_KEY=""
ARG VITE_API_URL=""
ARG VITE_API_TOKEN=""
ENV VITE_COINGECKO_API_KEY=$VITE_COINGECKO_API_KEY
ENV VITE_TONCENTER_API_KEY=$VITE_TONCENTER_API_KEY
ENV VITE_API_URL=$VITE_API_URL
ENV VITE_API_TOKEN=$VITE_API_TOKEN

COPY . .
RUN pnpm install --frozen-lockfile && pnpm --filter @crypto-tracker/web build

FROM nginx:alpine
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
