import { getRpcBaseUrl, rpcFetch } from '@/services/rpc-client';
import type { AskJoshuaResponse, AskJoshuaTurn } from '../../shared/ask-joshua';

/** Sends one question (with recent turns for follow-ups) to Ask Joshua. */
export async function askJoshua(question: string, history: AskJoshuaTurn[], signal?: AbortSignal): Promise<AskJoshuaResponse> {
  const resp = await rpcFetch(`${getRpcBaseUrl()}/api/ask-joshua`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question, history }),
    signal,
  });
  if (!resp.ok) {
    let message = `Request failed (${resp.status})`;
    try {
      const body = (await resp.json()) as { error?: unknown };
      if (typeof body.error === 'string') message = body.error;
    } catch { /* keep the status message */ }
    throw new Error(message);
  }
  return (await resp.json()) as AskJoshuaResponse;
}
