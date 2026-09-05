import type { Config } from "@crypto-tracker/domain/types";
import { withReference } from "@crypto-tracker/domain/assets";
import { config as exampleConfig } from "./config.example";

/**
 * Личная конфигурация не хранится в репозитории, поэтому её отсутствие —
 * нормальное состояние свежего клона: приложение поднимается на примере.
 */
const localModules = import.meta.glob<{ config: import("@crypto-tracker/domain/assets").PersonalConfig }>(
  "./config.local.ts",
  { eager: true },
);
const local = Object.values(localModules)[0];

const resolved = withReference(local?.config ?? exampleConfig);

export const config: Config = resolved.config;
export const isUsingExampleConfig = local === undefined;

/**
 * Справочные таблицы, которые личная конфигурация заменила своими. Пустой
 * список — обычное состояние. Непустой означает, что новые Активы
 * из репозитория в эти таблицы больше не попадут, и владельцу об этом
 * говорят прямо, а не оставляют выяснять по пропавшим средствам.
 */
export const referenceOverrides: string[] = resolved.overrides;
