import type { Config } from "./domain/types";
import { config as exampleConfig } from "./config.example";

/**
 * Личная конфигурация не хранится в репозитории, поэтому её отсутствие —
 * нормальное состояние свежего клона: приложение поднимается на примере.
 */
const localModules = import.meta.glob<{ config: Config }>("./config.local.ts", { eager: true });
const local = Object.values(localModules)[0];

export const config: Config = local?.config ?? exampleConfig;
export const isUsingExampleConfig = local === undefined;
