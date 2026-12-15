import { getRpcBaseUrl, rpcFetch } from '@/services/rpc-client';
import type { LensResponse } from '../../shared/resilience-lens';

/** Fetches the Resilience Lens brief for one country (ISO3). */
export async function fetchResilienceLens(iso3: string, refresh = false, signal?: AbortSignal): Promise<LensResponse> {
  const params = new URLSearchParams({ country: iso3 });
  if (refresh) params.set('refresh', '1');
  const resp = await rpcFetch(`${getRpcBaseUrl()}/api/resilience-lens?${params.toString()}`, { signal });
  if (!resp.ok) {
    let message = `Request failed (${resp.status})`;
    try {
      const body = (await resp.json()) as { error?: unknown };
      if (typeof body.error === 'string') message = body.error;
    } catch { /* keep the status message */ }
    throw new Error(message);
  }
  return (await resp.json()) as LensResponse;
}
