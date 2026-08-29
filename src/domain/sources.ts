import { decodeFunctionResult, encodeFunctionData, parseAbi } from "viem";
import type { Config, NetworkConfig, ReadContext, Reading, Source, TokenAsset } from "./types";

/** Канонический адрес Multicall3 — подтверждён во всех шести Сетях. */
const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11";

const erc20Abi = parseAbi(["function balanceOf(address owner) view returns (uint256)"]);

const multicall3Abi = parseAbi([
  "struct Call3 { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call3[] calls) payable returns (Result[] returnData)",
]);

async function rpc(
  network: NetworkConfig,
  method: string,
  params: unknown[],
  context: ReadContext,
): Promise<string> {
  const response = (await context.transport(network.rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: context.signal,
  })) as { result?: string; error?: { message?: string } };

  if (typeof response.result !== "string") {
    throw new Error(
      `Узел ${network.id} не ответил на ${method}: ${response.error?.message ?? "нет поля result"}`,
    );
  }
  return response.result;
}

/**
 * Балансы всех токенов Сети читаются одним мультиколлом: чтение попадает
 * в один блок, поэтому перевод между Сетями не может задвоиться в сумме.
 * Нативная монета читается отдельным eth_getBalance.
 */
async function readTokenAmounts(
  network: NetworkConfig,
  tokens: TokenAsset[],
  address: string,
  context: ReadContext,
): Promise<bigint[]> {
  const callData = encodeFunctionData({
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [address as `0x${string}`],
  });

  const data = encodeFunctionData({
    abi: multicall3Abi,
    functionName: "aggregate3",
    args: [
      tokens.map((token) => ({
        target: token.contract as `0x${string}`,
        allowFailure: true,
        callData,
      })),
    ],
  });

  const raw = await rpc(network, "eth_call", [{ to: MULTICALL3, data }, "latest"], context);

  const results = decodeFunctionResult({
    abi: multicall3Abi,
    functionName: "aggregate3",
    data: raw as `0x${string}`,
  });

  return results.map((result, index) => {
    if (!result.success) {
      // Источник ответил, но Актив не прочитан. Молча считать это нулём нельзя:
      // сумма занизилась бы, а Снимок остался бы формально полным.
      throw new Error(`Не удалось прочитать ${tokens[index]!.symbol} в Сети ${network.id}`);
    }
    return decodeFunctionResult({
      abi: erc20Abi,
      functionName: "balanceOf",
      data: result.returnData,
    });
  });
}

function evmSource(network: NetworkConfig, address: string): Source {
  return {
    id: network.id,
    title: network.title,
    kind: "onchain",
    read: async (context): Promise<Reading[]> => {
      const readings: Reading[] = [];

      const nativeAmount = BigInt(await rpc(network, "eth_getBalance", [address, "latest"], context));
      readings.push({ asset: network.nativeAsset, amount: nativeAmount, address });

      if (network.tokens.length > 0) {
        const amounts = await readTokenAmounts(network, network.tokens, address, context);
        network.tokens.forEach((token, index) => {
          readings.push({ asset: token, amount: amounts[index]!, address });
        });
      }

      // Актив с нулевым остатком в Снимок не попадает.
      return readings.filter((reading) => reading.amount > 0n);
    },
  };
}

/**
 * Разворачивает конфигурацию в список Источников. Подсчёт Портфеля —
 * это обход этого списка: новый вид Источника добавляется сюда и не
 * трогает существующие.
 */
export function listSources(config: Config): Source[] {
  return config.networks
    .filter((network) => network.enabled !== false)
    .map((network) => evmSource(network, config.evmAddress));
}
