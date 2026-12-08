import { AI_PROVIDER_PRESETS, type AIProviderId, type AISettings } from '@wondertech/shared';
import { decryptSecret } from './secrets.js';

/** The provider that takes over when the primary fails: Groq <-> NVIDIA by default. */
export function defaultFallbackFor(provider: AIProviderId): AIProviderId | 'none' {
  if (provider === 'groq') return 'nvidia';
  if (provider === 'nvidia') return 'groq';
  return 'none';
}

/**
 * Keep a saved key/model per provider (profiles) so switching the primary provider never loses
 * a key, and migrate older single-provider settings into that shape.
 */
export function normalizeAISettings(cfg: AISettings): AISettings {
  const profiles = { ...(cfg.profiles || {}) };
  if (cfg.provider !== 'deterministic') {
    const cur = profiles[cfg.provider] || {};
    profiles[cfg.provider] = {
      ...cur,
      baseUrl: cur.baseUrl || cfg.baseUrl,
      model: cur.model || cfg.model,
      apiKey: cur.apiKey || cfg.apiKey
    };
  }
  const primary = profiles[cfg.provider];
  return {
    ...cfg,
    baseUrl: primary?.baseUrl || cfg.baseUrl,
    model: primary?.model || cfg.model,
    apiKey: primary?.apiKey || cfg.apiKey,
    fallbackProvider: cfg.fallbackProvider ?? defaultFallbackFor(cfg.provider),
    profiles
  };
}

/** Full connection settings for one provider, from its saved profile and its preset. */
export function providerConfig(cfg: AISettings, id: AIProviderId): AISettings | null {
  if (id === 'deterministic') return null;
  const preset = AI_PROVIDER_PRESETS.find((p) => p.id === id);
  const prof = cfg.profiles?.[id] || {};
  const rawApiKey = prof.apiKey || (cfg.provider === id ? cfg.apiKey : undefined);
  const apiKey = rawApiKey ? decryptSecret(rawApiKey) : undefined;
  const baseUrl = prof.baseUrl || (cfg.provider === id ? cfg.baseUrl : '') || preset?.baseUrl || '';
  const model = prof.model || (cfg.provider === id ? cfg.model : '') || preset?.defaultModel || '';
  if (!baseUrl || !model) return null;
  if (preset?.requiresKey !== false && id !== 'ollama' && id !== 'custom' && !apiKey) return null;
  return { provider: id, baseUrl, model, apiKey, temperature: cfg.temperature, profiles: cfg.profiles };
}

/** Settings as shown to the browser: never includes any API key, only whether one is stored. */
export function publicAISettings(cfg: AISettings): AISettings {
  const profiles: AISettings['profiles'] = {};
  for (const [id, p] of Object.entries(cfg.profiles || {})) {
    if (!p) continue;
    profiles[id as AIProviderId] = { baseUrl: p.baseUrl, model: p.model, hasApiKey: Boolean(p.apiKey) };
  }
  return {
    provider: cfg.provider,
    baseUrl: cfg.baseUrl,
    model: cfg.model,
    temperature: cfg.temperature,
    hasApiKey: Boolean(cfg.apiKey),
    fallbackProvider: cfg.fallbackProvider ?? defaultFallbackFor(cfg.provider),
    profiles
  };
}
