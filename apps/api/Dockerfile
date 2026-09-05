# Сервер собирается из корня монорепо: домен ему нужен собранным, а лежит он
# в соседнем пакете. Контекст сборки поэтому — весь репозиторий.
FROM node:22-alpine

RUN corepack enable
WORKDIR /repo

COPY . .

RUN pnpm install --frozen-lockfile \
 && pnpm --filter @crypto-tracker/domain build \
 && pnpm --filter @crypto-tracker/api exec prisma generate \
 && pnpm --filter @crypto-tracker/api build

EXPOSE 3001

# Миграции применяются перед стартом, а не отдельным ручным шагом: сервер,
# поднявшийся на старой схеме, падал бы на первом же запросе, и причина
# выглядела бы как ошибка кода.
CMD ["sh", "-c", "pnpm --filter @crypto-tracker/api exec prisma migrate deploy && node apps/api/dist/main.js"]
