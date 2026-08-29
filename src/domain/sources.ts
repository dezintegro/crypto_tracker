import type { Config, ReadContext, Reading, Source } from "./types";

async function readNativeAmount(
  rpcUrl: string,
  sourceId: string,
  address: string,
  context: ReadContext,
): Promise<bigint> {
  const response = (await context.transport(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "eth_getBalance",
      params: [address, "latest"],
    }),
    signal: context.signal,
  })) as { result?: string };

  if (typeof response.result !== "string") {
    throw new Error(`Узел ${sourceId} не вернул количество нативной монеты`);
  }
  return BigInt(response.result);
}

/**
 * Разворачивает конфигурацию в список Источников. Подсчёт Портфеля —
 * это обход этого списка: новый вид Источника добавляется сюда и не
 * трогает существующие.
 */
export function listSources(config: Config): Source[] {
  return config.networks.map(
    (network): Source => ({
      id: network.id,
      title: network.title,
      kind: "onchain",
      read: async (context): Promise<Reading[]> => [
        {
          asset: network.nativeAsset,
          amount: await readNativeAmount(network.rpcUrl, network.id, config.evmAddress, context),
          address: config.evmAddress,
        },
      ],
    }),
  );
}
