/* Runtime model-provider management: list/connect/disconnect API or local providers via app-server control requests. */
import type { ApiModelInfo, ApiModelPricing, ModelOption, ProviderField, ProviderSummary } from "../types.js";
import { request } from "./control.js";
import { modelUsageCounts } from "./cookbook.js";

/**
 * Model providers for the local backend: the API keys and local inference
 * servers the runtime sends prompts to. Credentials are stored by the runtime,
 * never by this app.
 */

// Wire shapes from the app server protocol (protocol_v2 in @letta-ai/letta-code).
// They are declared here because the package's type export for them does not
// resolve under Node module resolution.
type WireField = {
  key: string;
  label: string;
  placeholder?: string;
  secret?: boolean;
  required?: boolean;
};

type WireConnection = {
  is_connected: boolean;
  provider_name?: string;
  auth_type?: "api" | "oauth";
  base_url?: string;
};

type WireProvider = {
  id: string;
  display_name: string;
  description: string;
  provider_name: string;
  is_oauth?: boolean;
  fields?: WireField[];
  auth_methods?: Array<{ id: string; label: string; description: string; fields: WireField[] }>;
  connected_providers: WireConnection[];
};

type ProvidersReply = { type: string; providers: WireProvider[] };

type ModelsReply = {
  type: string;
  entries: Array<{ id: string; handle: string; label?: string }>;
  available_handles?: string[] | null;
};

function toField(field: WireField): ProviderField {
  return {
    key: field.key,
    label: field.label,
    placeholder: field.placeholder ?? null,
    secret: field.secret ?? false,
    required: field.required ?? false,
  };
}

function toProviderSummary(entry: WireProvider): ProviderSummary {
  return {
    id: entry.id,
    name: entry.display_name,
    description: entry.description,
    oauth: entry.is_oauth ?? false,
    fields: (entry.fields ?? []).map(toField),
    authMethods: (entry.auth_methods ?? []).map((method) => ({
      id: method.id,
      label: method.label,
      description: method.description,
      fields: method.fields.map(toField),
    })),
    connections: entry.connected_providers
      .filter((state) => state.is_connected)
      .map((state) => ({
        name: state.provider_name ?? entry.provider_name,
        authType: state.auth_type ?? null,
        baseUrl: state.base_url ?? null,
      })),
  };
}

export async function listProviders(): Promise<ProviderSummary[]> {
  const reply = await request<ProvidersReply>("list_connect_providers", { target: "local" });
  return reply.providers.map(toProviderSummary);
}

export async function connectProvider(input: {
  providerId: string;
  authMethodId?: string;
  fields: Record<string, string>;
}): Promise<ProviderSummary[]> {
  // Empty optional fields are left out so the runtime applies its defaults.
  const fields = Object.fromEntries(
    Object.entries(input.fields)
      .map(([key, value]) => [key, value.trim()])
      .filter(([, value]) => value),
  );
  const reply = await request<ProvidersReply>("connect_provider", {
    target: "local",
    provider_id: input.providerId,
    ...(input.authMethodId ? { auth_method_id: input.authMethodId } : {}),
    fields,
  });
  return reply.providers.map(toProviderSummary);
}

/** Connect the harness's llama.cpp provider to the local llama-server so its
 * served model IDs are addressable (otherwise sends fail with Unknown model). */
export async function connectLlamaCppProvider(port?: number): Promise<void> {
  const fallback = Number((process.env.OSS_UI_LLAMA_PORTS ?? "8099,8080").split(",")[0]) || 8099;
  const baseUrl = `http://127.0.0.1:${port ?? fallback}/v1`;
  await connectProvider({ providerId: "llama-cpp", fields: { baseUrl } });
}

export async function disconnectProvider(input: {
  providerId: string;
  providerName?: string;
}): Promise<ProviderSummary[]> {
  const reply = await request<ProvidersReply>("disconnect_provider", {
    target: "local",
    provider_id: input.providerId,
    ...(input.providerName ? { provider_name: input.providerName } : {}),
  });
  return reply.providers.map(toProviderSummary);
}

let apiCatalogCache: { at: number; value: ApiModelInfo[] } | null = null;

/** Public OpenRouter model catalog: context, pricing, modalities and capability flags
 *  used by the API tab's model cards. Cached for 10 minutes. */
function withModelUsage(items: ApiModelInfo[]): ApiModelInfo[] {
  let counts: Record<string, number> = {};
  try {
    counts = modelUsageCounts();
  } catch {
    // usage is best effort
  }
  return items.map((item) => ({
    ...item,
    usage: counts[`openrouter/${item.id}`] ?? counts[item.id] ?? 0,
  }));
}

export async function getApiModelCatalog(): Promise<ApiModelInfo[]> {
  if (apiCatalogCache && Date.now() - apiCatalogCache.at < 10 * 60_000) {
    return withModelUsage(apiCatalogCache.value);
  }
  try {
    const response = await fetch("https://openrouter.ai/api/v1/models", {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) return apiCatalogCache?.value ?? [];
    const body = (await response.json()) as {
      data?: Array<{
        id?: string;
        name?: string;
        description?: string;
        context_length?: number;
        architecture?: {
          input_modalities?: string[];
          output_modalities?: string[];
        };
        pricing?: Record<string, string | number | null | undefined>;
        top_provider?: { max_completion_tokens?: number; is_moderated?: boolean };
        supported_parameters?: string[];
        is_open_weight?: boolean;
        hugging_face_id?: string | null;
        knowledge_cutoff?: string | null;
        created?: number;
        reasoning?: {
          mandatory?: boolean;
          default_enabled?: boolean;
          supported_efforts?: string[];
          default_effort?: string | null;
        };
      }>;
    };
    const price = (value: string | number | null | undefined): number | null => {
      if (value === null || value === undefined) return null;
      const parsed = typeof value === "number" ? value : Number(value);
      if (!Number.isFinite(parsed) || parsed <= 0) return null;
      return parsed * 1_000_000;
    };
    const value: ApiModelInfo[] = (body.data ?? [])
      .filter((item) => typeof item.id === "string" && item.id)
      .map((item) => {
        const params = new Set(item.supported_parameters ?? []);
        const inputs = item.architecture?.input_modalities ?? [];
        const outputs = item.architecture?.output_modalities ?? [];
        return {
          provider: "openrouter",
          id: item.id!,
          name: item.name || item.id!,
          description: item.description,
          contextLength: item.context_length,
          maxCompletionTokens: item.top_provider?.max_completion_tokens,
          inputModalities: inputs,
          outputModalities: outputs,
          inputPricePerMillion: price(item.pricing?.prompt),
          outputPricePerMillion: price(item.pricing?.completion),
          cacheReadPricePerMillion: price(item.pricing?.input_cache_read),
          cacheWritePricePerMillion: price(item.pricing?.input_cache_write),
          supportsTools: params.has("tools") || params.has("tool_choice"),
          supportsVision: inputs.includes("image"),
          supportsReasoning: params.has("reasoning") || params.has("include_reasoning") || params.has("reasoning_effort") || Boolean(item.reasoning),
          reasoningSupportedEfforts: item.reasoning?.supported_efforts,
          reasoningDefaultEffort: item.reasoning?.default_effort ?? null,
          reasoningMandatory: item.reasoning?.mandatory,
          reasoningDefaultEnabled: item.reasoning?.default_enabled,
          supportsStructuredOutputs: params.has("structured_outputs") || params.has("response_format"),
          supportsParallelToolCalls: params.has("parallel_tool_calls"),
          isModerated: item.top_provider?.is_moderated,
          isOpenWeight: item.is_open_weight,
          huggingFaceId: item.hugging_face_id ?? null,
          knowledgeCutoff: item.knowledge_cutoff ?? null,
          created: item.created,
        };
      });
    apiCatalogCache = { at: Date.now(), value };
    return withModelUsage(value);
  } catch {
    return withModelUsage(apiCatalogCache?.value ?? []);
  }
}


type EndpointPricing = {
  prompt?: string | number;
  completion?: string | number;
  input_cache_read?: string | number;
  discount?: number;
  overrides?: EndpointPricing[];
  utc_start?: number;
  utc_end?: number;
  utc_days?: string[];
};

type EndpointEntry = {
  pricing?: EndpointPricing;
  overrides?: EndpointPricing[];
};

type EndpointPricingCache = { at: number; endpoints: EndpointEntry[] };
const endpointPricingCache = new Map<string, EndpointPricingCache>();

function toNumber(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

/** OpenRouter override windows encode times as HHMM (100 = 01:00, 1000 = 10:00, 0 = 00:00/24:00). */
function hhmmToMinutes(value: number | undefined, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const whole = Math.trunc(value);
  const hours = Math.floor(whole / 100);
  const minutes = whole % 100;
  return Math.min(24 * 60, Math.max(0, hours * 60 + minutes));
}

const UTC_DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

function overrideMatches(override: EndpointPricing, now: Date): boolean {
  const days = (override.utc_days ?? []).map((day) => day.toLowerCase());
  if (days.length > 0 && !days.includes(UTC_DAYS[now.getUTCDay()]!)) return false;
  const start = hhmmToMinutes(override.utc_start, 0);
  const rawEnd = hhmmToMinutes(override.utc_end, 24 * 60);
  const end = rawEnd === 0 ? 24 * 60 : rawEnd;
  const minute = now.getUTCHours() * 60 + now.getUTCMinutes();
  if (start <= end) return minute >= start && minute < end;
  // Window crosses midnight.
  return minute >= start || minute < end;
}

/** Time-of-day pricing: OpenRouter endpoints can carry UTC overrides (peak/off-peak). */
export async function getApiModelPricing(handle: string): Promise<ApiModelPricing | null> {
  if (!handle.startsWith("openrouter/")) return null;
  const id = handle.slice("openrouter/".length);
  let cached = endpointPricingCache.get(id);
  if (!cached || Date.now() - cached.at > 10 * 60_000) {
    try {
      const encoded = id.split("/").map(encodeURIComponent).join("/");
      const response = await fetch(`https://openrouter.ai/api/v1/models/${encoded}/endpoints`, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) {
        const body = (await response.json()) as { data?: { endpoints?: EndpointEntry[] } };
        cached = { at: Date.now(), endpoints: body.data?.endpoints ?? [] };
        endpointPricingCache.set(id, cached);
      }
    } catch {
      // keep prior cache if any
    }
  }
  if (!cached || cached.endpoints.length === 0) return null;

  const now = new Date();
  type Ranked = {
    effectivePrompt: number;
    effectiveCompletion: number;
    lowPrompt: number;
    lowCompletion: number;
    hasOverride: boolean;
  };
  const ranked: Ranked[] = [];
  for (const endpoint of cached.endpoints) {
    const basePrompt = toNumber(endpoint.pricing?.prompt);
    const baseCompletion = toNumber(endpoint.pricing?.completion);
    if (basePrompt === null || baseCompletion === null) continue;
    const overrides = endpoint.pricing?.overrides ?? endpoint.overrides ?? [];
    const matching = overrides.find((override) => overrideMatches(override, now));
    const effectivePrompt = toNumber(matching?.prompt) ?? basePrompt;
    const effectiveCompletion = toNumber(matching?.completion) ?? baseCompletion;
    const prompts = [basePrompt, ...overrides.map((override) => toNumber(override.prompt)).filter((value): value is number => value !== null)];
    const completions = [baseCompletion, ...overrides.map((override) => toNumber(override.completion)).filter((value): value is number => value !== null)];
    // Choose the lowest-price pair from the same endpoint state (base or one override).
    let lowPrompt = basePrompt;
    let lowCompletion = baseCompletion;
    for (const prompt of prompts) {
      if (prompt < lowPrompt) {
        lowPrompt = prompt;
        lowCompletion = completions[0] ?? baseCompletion;
        const matchingOverride = overrides.find((override) => toNumber(override.prompt) === prompt);
        if (matchingOverride) lowCompletion = toNumber(matchingOverride.completion) ?? lowCompletion;
      }
    }
    ranked.push({
      effectivePrompt,
      effectiveCompletion,
      lowPrompt,
      lowCompletion,
      hasOverride: overrides.length > 0,
    });
  }
  if (ranked.length === 0) return null;
  const current = [...ranked].sort(
    (a, b) => a.effectivePrompt - b.effectivePrompt || a.effectiveCompletion - b.effectiveCompletion,
  )[0]!;
  const lowest = [...ranked].sort(
    (a, b) => a.lowPrompt - b.lowPrompt || a.lowCompletion - b.lowCompletion,
  )[0]!;
  const hasTimeOverrides = ranked.some((entry) => entry.hasOverride);
  const demand: ApiModelPricing["demand"] = !hasTimeOverrides
    ? "standard"
    : current.effectivePrompt > lowest.lowPrompt * 1.02
      ? "peak"
      : "low";
  const perMillion = (value: number) => Math.round(value * 1_000_000 * 1_000) / 1_000;
  return {
    handle,
    provider: "openrouter",
    demand,
    hasTimeOverrides,
    currentInputPerMillion: perMillion(current.effectivePrompt),
    currentOutputPerMillion: perMillion(current.effectiveCompletion),
    lowestInputPerMillion: perMillion(lowest.lowPrompt),
    lowestOutputPerMillion: perMillion(lowest.lowCompletion),
    updatedAt: Date.now(),
  };
}

/** Context/output limits for an API model handle (OpenRouter catalog). API
 *  models share one large context window; cap the output reserve so the prompt
 *  budget does not collapse to a few percent of a 1M window. */
export async function getApiModelLimits(
  handle: string,
): Promise<{
  contextWindowLimit?: number;
  maxTokens?: number;
  supportsReasoning?: boolean;
  reasoningEfforts?: string[];
  reasoningDefaultEffort?: string | null;
} | null> {
  if (!handle.startsWith("openrouter/")) return null;
  const id = handle.slice("openrouter/".length);
  const info = (await getApiModelCatalog()).find((model) => model.id === id);
  if (!info?.contextLength) return null;
  const standardEfforts = ["none", "minimal", "low", "medium", "high", "xhigh"];
  const supported = (info.reasoningSupportedEfforts ?? [])
    .filter((effort) => standardEfforts.includes(effort))
    .sort((a, b) => standardEfforts.indexOf(a) - standardEfforts.indexOf(b));
  const fallbackEfforts = info.reasoningMandatory ? ["low", "medium", "high"] : ["none", "low", "medium", "high"];
  return {
    contextWindowLimit: info.contextLength,
    maxTokens: Math.min(info.maxCompletionTokens ?? 32_768, 32_768),
    supportsReasoning: Boolean(info.supportsReasoning),
    reasoningEfforts: supported.length > 0 ? supported : fallbackEfforts,
    reasoningDefaultEffort: info.reasoningDefaultEffort ?? null,
  };
}

/**
 * The model catalog. `refresh` bypasses the runtime's availability cache, which
 * is needed right after a provider is connected or removed.
 */
export async function listModels(refresh = false): Promise<ModelOption[]> {
  const reply = await request<ModelsReply>("list_models", { force: refresh });
  const available = reply.available_handles ? new Set(reply.available_handles) : null;
  const seen = new Set<string>();
  const models: ModelOption[] = [];
  for (const { id, handle, label } of reply.entries) {
    if ((available && !available.has(handle)) || seen.has(handle)) continue;
    seen.add(handle);
    models.push({ id, handle, label: label || handle });
  }
  return await configuredFirst(models);
}

/**
 * Bundled catalogs can list hundreds of models for providers the user never
 * set up (ambient credentials make them "available"), while a connected
 * provider's models land at the tail. Sorting connected providers first keeps
 * the models the user actually configured inside the picker's visible window.
 */
async function configuredFirst(models: ModelOption[]): Promise<ModelOption[]> {
  const configured = await configuredProviderNames();
  if (configured.size === 0) return models;
  const from = (model: ModelOption) => configured.has(model.handle.split("/")[0] ?? "");
  return [...models.filter(from), ...models.filter((model) => !from(model))];
}

async function configuredProviderNames(): Promise<Set<string>> {
  try {
    const reply = await request<ProvidersReply>("list_connect_providers", { target: "local" });
    const names = new Set<string>();
    for (const provider of reply.providers ?? []) {
      for (const connection of provider.connected_providers ?? []) {
        if (connection.is_connected) names.add(connection.provider_name ?? provider.provider_name);
      }
    }
    return names;
  } catch {
    // Without the provider list (e.g. a remote backend), keep the runtime's order.
    return new Set();
  }
}
