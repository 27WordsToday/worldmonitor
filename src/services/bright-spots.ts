import { getRpcBaseUrl, rpcFetch } from '@/services/rpc-client';
import { premiumFetch } from '@/services/premium-fetch';
import { NewsServiceClient } from '@/generated/client/worldmonitor/news/v1/service_client';
import type { BrightSpotsResponse } from '../../shared/bright-spots';

/** Bright Spots for a town or address within radiusKm (8, 16 or 40). */
export async function fetchBrightSpots(place: string, radiusKm: number, signal?: AbortSignal): Promise<BrightSpotsResponse> {
  const params = new URLSearchParams({ place, radius: String(radiusKm) });
  const resp = await rpcFetch(`${getRpcBaseUrl()}/api/bright-spots?${params.toString()}`, { signal });
  if (!resp.ok) {
    let message = `Request failed (${resp.status})`;
    try {
      const body = (await resp.json()) as { error?: unknown };
      if (typeof body.error === 'string') message = body.error;
    } catch { /* keep the status message */ }
    throw new Error(message);
  }
  return (await resp.json()) as BrightSpotsResponse;
}

const WARM_EVERY_MS = 20 * 60 * 1000;
let warmedAt = 0;
let client: NewsServiceClient | null = null;

/**
 * Asks for the Good News edition's digest, as the Good News view does, so its
 * headlines reach the archive that Bright Spots searches even when nobody
 * opens that view. At most once per 20 minutes; failures are ignored.
 */
export async function warmGoodNewsDigest(): Promise<void> {
  if (Date.now() - warmedAt < WARM_EVERY_MS) return;
  warmedAt = Date.now();
  try {
    client ??= new NewsServiceClient(getRpcBaseUrl(), { fetch: premiumFetch });
    await client.listFeedDigest({ variant: 'happy', lang: 'en', category: '' });
  } catch {
    warmedAt = 0;
  }
}
