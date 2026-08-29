import type { Transport } from "./domain/types";

/** Боевой transport: единственное место в приложении, где происходит запрос в сеть. */
export const httpTransport: Transport = async (url, init) => {
  const response = await fetch(url, init);
  if (!response.ok) {
    throw new Error(`Запрос к ${url} завершился со статусом ${response.status}`);
  }
  return response.json();
};
