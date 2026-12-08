import type {
  WebSearchProviderId,
  WebSearchResultItem,
  WebSearchResponse,
  WebSearchSettings
} from '@wondertech/shared';
import { decryptSecret } from './secrets.js';

const PROVIDER_ORDER: WebSearchProviderId[] = ['tavily', 'brave', 'exa', 'you'];

export function sanitizeWebSearchSettings(cfg: WebSearchSettings): WebSearchSettings {
  const configured: Partial<Record<WebSearchProviderId, boolean>> = {};
  for (const id of PROVIDER_ORDER) {
    configured[id] = Boolean(cfg.keys?.[id]?.trim());
  }
  return {
    enabled: Boolean(cfg.enabled),
    primaryProvider: cfg.primaryProvider || 'tavily',
    keys: {},
    configured
  };
}

async function callTavily(apiKey: string, query: string, maxResults: number): Promise<{ answer?: string; results: WebSearchResultItem[] }> {
  const res = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: apiKey,
      query,
      search_depth: 'basic',
      max_results: maxResults,
      include_answer: true
    }),
    signal: AbortSignal.timeout(20000)
  });
  if (!res.ok) throw new Error(`Tavily HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 180)}`);
  const data = (await res.json()) as {
    answer?: string;
    results?: { title?: string; url?: string; content?: string; published_date?: string }[];
  };
  return {
    answer: data.answer,
    results: (data.results || []).map((r) => ({
      title: r.title || 'Untitled',
      url: r.url || '',
      snippet: (r.content || '').slice(0, 360),
      publishedDate: r.published_date
    }))
  };
}

async function callBrave(apiKey: string, query: string, maxResults: number): Promise<{ answer?: string; results: WebSearchResultItem[] }> {
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${maxResults}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'X-Subscription-Token': apiKey
    },
    signal: AbortSignal.timeout(20000)
  });
  if (!res.ok) throw new Error(`Brave HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 180)}`);
  const data = (await res.json()) as {
    web?: { results?: { title?: string; url?: string; description?: string; age?: string }[] };
  };
  return {
    results: (data.web?.results || []).map((r) => ({
      title: r.title || 'Untitled',
      url: r.url || '',
      snippet: (r.description || '').slice(0, 360),
      publishedDate: r.age
    }))
  };
}

async function callExa(apiKey: string, query: string, maxResults: number): Promise<{ answer?: string; results: WebSearchResultItem[] }> {
  const res = await fetch('https://api.exa.ai/search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey
    },
    body: JSON.stringify({
      query,
      numResults: maxResults,
      contents: { text: { maxCharacters: 400 } }
    }),
    signal: AbortSignal.timeout(20000)
  });
  if (!res.ok) throw new Error(`Exa HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 180)}`);
  const data = (await res.json()) as {
    results?: { title?: string; url?: string; text?: string; publishedDate?: string }[];
  };
  return {
    results: (data.results || []).map((r) => ({
      title: r.title || 'Untitled',
      url: r.url || '',
      snippet: (r.text || '').replace(/\s+/g, ' ').trim().slice(0, 360),
      publishedDate: r.publishedDate
    }))
  };
}

async function callYou(apiKey: string, query: string, maxResults: number): Promise<{ answer?: string; results: WebSearchResultItem[] }> {
  const url = `https://api.ydc-index.io/search?query=${encodeURIComponent(query)}&num_web_results=${maxResults}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'X-API-Key': apiKey
    },
    signal: AbortSignal.timeout(20000)
  });
  if (!res.ok) throw new Error(`You.com HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 180)}`);
  const data = (await res.json()) as {
    hits?: { title?: string; url?: string; description?: string; snippets?: string[] }[];
  };
  return {
    results: (data.hits || []).slice(0, maxResults).map((r) => ({
      title: r.title || 'Untitled',
      url: r.url || '',
      snippet: ((r.snippets && r.snippets[0]) || r.description || '').slice(0, 360)
    }))
  };
}

export async function runLiveWebSearch(
  cfg: WebSearchSettings,
  query: string,
  opts?: { provider?: WebSearchProviderId; maxResults?: number }
): Promise<WebSearchResponse> {
  const q = query.trim();
  if (!q) throw new Error('Search query cannot be empty.');
  const maxResults = Math.min(10, Math.max(1, opts?.maxResults ?? 5));

  const preferred = opts?.provider || cfg.primaryProvider || 'tavily';
  const order = [preferred, ...PROVIDER_ORDER.filter((p) => p !== preferred)].filter((p) => Boolean(cfg.keys?.[p]?.trim()));
  if (order.length === 0) {
    throw new Error('No web search API key configured yet (Settings -> Web Search APIs).');
  }

  const started = Date.now();
  const errors: string[] = [];

  for (const id of order) {
    const key = (decryptSecret(cfg.keys[id]) || '').trim();
    try {
      const out =
        id === 'tavily'
          ? await callTavily(key, q, maxResults)
          : id === 'brave'
            ? await callBrave(key, q, maxResults)
            : id === 'exa'
              ? await callExa(key, q, maxResults)
              : await callYou(key, q, maxResults);
      return {
        query: q,
        providerUsed: id,
        answer: out.answer,
        results: out.results,
        latencyMs: Date.now() - started
      };
    } catch (err) {
      errors.push(`${id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  throw new Error(`All configured web search providers failed (${errors.join(' | ')})`);
}
