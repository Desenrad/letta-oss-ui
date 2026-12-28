/*
 * Settings dialog (Connection, Providers, Presets, Permissions, Voice, Wire,
 * Usage, Developer). Each tab is a panel component; settings writes go through
 * saveSettings({...}) which calls the bridge. The Developer tab toggles
 * developerMode, exposing Inspect/Search code and the Dev Mode overlay.
 */
import { useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { createPortal } from "react-dom";
import { isCriticalTool, useAppStore, type SettingsTab } from "../store";
import type { AgentToolsetStatus, AppSettings, BackendKind, DreamStatus, Preset, RemoteHostState, SettingsUpdate, ToolPolicy } from "../types";
import { CloseIcon, Spinner } from "./icons";
import { ProvidersPanel } from "./ProvidersPanel";
import { MicrophoneTester } from "./MicrophoneTester";
import { FEATURE_MAP } from "./Onboarding";
import { DEFAULT_PRESETS } from "../lib/presets";
import { useDesignPreview } from "../lib/designPreview";
import { PhoneLinkButton } from "./PhoneConnect";
import { formatConnectionDetail } from "../lib/connectionDisplay";
import { copyText } from "../lib/clipboard";

const TABS: Array<{ id: SettingsTab; label: string }> = [
  { id: "connection", label: "Connection" },
  { id: "providers", label: "Providers" },
  { id: "usage", label: "API Usage" },
  { id: "presets", label: "Presets" },
  { id: "permissions", label: "Permissions" },
  { id: "toolset", label: "Toolset" },
  { id: "voice", label: "Voice" },
  { id: "wire", label: "Wire" },
  { id: "remote", label: "Remote" },
  { id: "dream", label: "Dream" },
  { id: "features", label: "Features" },
  { id: "developer", label: "Developer" },
];

/** Tools worth a saved answer. Anything else still asks. */
const KNOWN_TOOLS = [
  "Bash",
  "Read",
  "Write",
  "Edit",
  "MultiEdit",
  "Glob",
  "Grep",
  "WebFetch",
  "WebSearch",
  "Agent",
  "Skill",
];

const BACKENDS: Array<{ kind: BackendKind; label: string; detail: string }> = [
  {
    kind: "local",
    label: "This computer",
    detail: "Agents and their memory are stored on this machine. No account needed.",
  },
];

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="grid gap-1.5">
      <span className="text-xs font-medium text-ink-700">{label}</span>
      {children}
      {hint && <span className="text-xs text-muted">{hint}</span>}
    </label>
  );
}

function SettingsForm({ settings, onClose }: { settings: AppSettings; onClose: () => void }) {
  const connection = useAppStore((state) => state.connection);
  const saveSettings = useAppStore((state) => state.saveSettings);
  const reconnect = useAppStore((state) => state.reconnect);

  const [backend, setBackend] = useState(settings.backend);
  const [apiKey, setApiKey] = useState("");
  const [apiBaseUrl, setApiBaseUrl] = useState(settings.apiBaseUrl);
  const [serverUrl, setServerUrl] = useState(settings.serverUrl);
  const [serverToken, setServerToken] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [lite, setLite] = useState(settings.liteMode);
  const [memoryOff, setMemoryOff] = useState(settings.memoryDisabled);
  const [searxng, setSearxng] = useState(settings.searxngUrl);
  const [braveKey, setBraveKey] = useState("");
  const [providerKeys, setProviderKeys] = useState<Record<string, string>>({});
  const [providers, setProviders] = useState<string[]>(
    settings.searchProviders.length > 0
      ? settings.searchProviders
      : ["google", "bing", "ddg", "mojeek"],
  );
  const [preferred, setPreferred] = useState(settings.searchPreferred);
  const [error, setError] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [searxngNote, setSearxngNote] = useState("");
  const [openProvider, setOpenProvider] = useState<string | null>(null);
  const [probes, setProbes] = useState<
    Array<{ id: string; ok: boolean; ms: number; results: number; detail: string }> | null
  >(null);

  // Checks the URL on screen, the usual Docker ports, and any searxng
  // container's published port, then fills in the first one that answers.
  const detectSearxng = async () => {
    setDetecting(true);
    setSearxngNote("");
    try {
      const found = await window.bridge.findSearxng(searxng.trim());
      if (found.url) {
        setSearxng(found.url);
        setSearxngNote(`Found a working instance at ${found.url}. Save to use it.`);
      } else {
        const why = found.tried
          .slice(0, 4)
          .map((entry) => `${entry.url} (${entry.detail})`)
          .join(", ");
        setSearxngNote(`Nothing answered. Tried ${why}`);
      }
    } catch (failure) {
      setSearxngNote(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setDetecting(false);
    }
  };

  // Tests the providers as they are on screen, saving first so the chain runs
  // with the URL, key and checkboxes the user is looking at.
  const testSearch = async () => {
    setProbing(true);
    setError(null);
    setProbes(null);
    try {
      const probeUpdate: SettingsUpdate = {
        searxngUrl: searxng.trim(),
        searchProviders: providers,
        searchPreferred: preferred,
      };
      if (braveKey.trim()) probeUpdate.braveApiKey = braveKey.trim();
      if (Object.keys(providerKeys).length > 0) probeUpdate.searchProviderKeys = providerKeys;
      await saveSettings(probeUpdate);
      setProbes(await window.bridge.probeSearch("letta ai agent", providers));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setProbing(false);
    }
  };

  const save = async () => {
    setSaving(true);
    setSaved(false);
    setError(null);
    const update: SettingsUpdate = { backend };
    if (backend === "cloud") {
      update.apiBaseUrl = apiBaseUrl;
      // An empty field keeps the saved key.
      if (apiKey.trim()) update.apiKey = apiKey;
    }
    if (backend === "remote") {
      update.serverUrl = serverUrl;
      if (serverToken.trim()) update.serverToken = serverToken;
    }
    // Search providers are not backend specific, so they always save.
    update.searxngUrl = searxng.trim();
    if (braveKey.trim()) update.braveApiKey = braveKey.trim();
    if (Object.keys(providerKeys).length > 0) update.searchProviderKeys = providerKeys;
    update.searchProviders = providers;
    update.searchPreferred = preferred;
    try {
      await saveSettings(update);
      setApiKey("");
      setServerToken("");
      setBraveKey("");
      setProviderKeys({});
      setSaved(true);
      window.setTimeout(() => setSaved(false), 2400);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSaving(false);
    }
  };

  const canSave = backend !== "remote" || serverUrl.trim().length > 0;
  const preferredLabels: Record<string, string> = {
    ddg: "DuckDuckGo",
    google: "Google",
    searxng: "SearXNG",
    brave: "Brave",
    bing: "Bing",
    mojeek: "Mojeek",
  };
  const preferredWarning = !preferred
    ? ""
    : !providers.includes(preferred)
      ? `${preferredLabels[preferred] ?? preferred} is selected as your preferred search, but it is not enabled. Enable it below or choose "No preference selected".`
      : preferred === "searxng" && !searxng.trim()
        ? "SearXNG is selected as your preferred search, but no SearXNG URL is configured."
        : preferred === "brave" && !braveKey.trim() && !settings.hasBraveApiKey
          ? "Brave is selected as your preferred search, but no Brave API key is configured."
          : probes?.find((probe) => probe.id === preferred && !probe.ok)
            ? `${preferredLabels[preferred] ?? preferred} is selected as your preferred search, but its last test failed.`
            : "";

  return (
    <form
      className="mt-4 grid gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSave) void save();
      }}
    >
      <fieldset className="grid gap-2">
        <legend className="mb-2 text-xs font-medium text-ink-700">Where your agents live</legend>
        {BACKENDS.map((option) => (
          <label
            key={option.kind}
            className={`flex cursor-pointer gap-3 rounded-xl border px-3.5 py-3 transition-colors ${backend === option.kind ? "border-accent bg-accent-subtle" : "border-border hover:bg-surface-tertiary"}`}
          >
            <input
              type="radio"
              name="backend"
              className="mt-1 accent-[var(--color-accent)]"
              checked={backend === option.kind}
              onChange={() => setBackend(option.kind)}
            />
            <span>
              <span className="block text-sm font-medium text-ink-900">{option.label}</span>
              <span className="block text-xs text-muted">{option.detail}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-border px-3.5 py-3 transition-colors hover:bg-surface-tertiary">
        <input
          type="checkbox"
          className="mt-1 accent-[var(--color-accent)]"
          checked={lite}
          onChange={(event) => {
            setLite(event.target.checked);
            void saveSettings({ liteMode: event.target.checked });
          }}
        />
        <span>
          <span className="block text-sm font-medium text-ink-900">Fast mode</span>
          <span className="block text-xs text-muted">
            Drops the skills index from the prompt so a small local model carries less. Tools and
            thinking are unchanged. Applies to the next message.
          </span>
        </span>
      </label>

      <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-border px-3.5 py-3 transition-colors hover:bg-surface-tertiary">
        <input
          type="checkbox"
          className="mt-1 accent-[var(--color-accent)]"
          checked={memoryOff}
          onChange={(event) => {
            const next = event.target.checked;
            setMemoryOff(next);
            void saveSettings({ memoryDisabled: next }).then(() => {
              const state = useAppStore.getState();
              if (next) {
                // Switching memory off starts a fresh chat: earlier conversation
                // context must not leak into a supposedly plain local chat.
                state.openChat(null);
                state.setNotice(
                  "Memory disabled - started a fresh chat so earlier context is not carried over. This chat runs without memory files, skills, mods or reflection.",
                  "info",
                );
              } else {
                state.setNotice("Memory enabled - new turns can use memory files and skills again.", "info");
              }
            }).catch(() => undefined);
          }}
        />
        <span>
          <span className="block text-sm font-medium text-ink-900">Disable memory</span>
          <span className="block text-xs text-muted">
            Runs each message like a plain local LLM: no memory files, skills, mods or reflection
            are sent, and nothing is saved back. The model override is skipped too. Applies to the
            next message.
          </span>
        </span>
      </label>

      <div className="grid gap-3">
        <div>
          <span className="block text-sm font-medium text-ink-900">Search providers</span>
          <span className="block text-xs text-muted">
            Tried top to bottom; the first one that returns results wins. Nothing here needs a key
            except Brave, and nothing leaves this machine except the query itself.
          </span>
        </div>
        <Field
          label="Preferred search"
          hint="Tried first, whatever order the boxes are in. DuckDuckGo and Google search through a real browser here, so they look like your own browsing rather than a script."
        >
          <select
            value={preferred}
            onChange={(event) => setPreferred(event.target.value)}
            className="field"
          >
            <option value="">No preference selected</option>
            <option value="ddg">DuckDuckGo</option>
            <option value="google">Google</option>
            <option value="searxng">SearXNG</option>
            <option value="brave">Brave</option>
            <option value="bing">Bing</option>
            <option value="mojeek">Mojeek</option>
          </select>
          {preferredWarning ? (
            <p className="text-[11px] leading-snug text-warning" role="status">
              {preferredWarning}
            </p>
          ) : null}
        </Field>
        {[
          {
            id: "google",
            label: "Google (web results)",
            note: "No key needed. Searches in a hidden browser (real Chromium).",
            detail: "No API key or signup. Results are read from Google's web page in a hidden browser, so they look like normal browsing. Google can show a consent wall or CAPTCHA; enable another provider as a fallback.",
            keyUrl: "https://developers.google.com/custom-search/v1/overview",
          },
          {
            id: "searxng",
            label: "SearXNG instance",
            note: "Self-hosted metasearch; needs its URL.",
            detail: "Point at a SearXNG base URL (for example http://127.0.0.1:8080). Its JSON output must be enabled in search.formats. No API key and no quota.",
            keyUrl: "https://docs.searxng.org/admin/installation.html",
          },
          {
            id: "brave",
            label: "Brave Search API",
            note: "Best quality; needs an API key (card required, $5 credit ~1,000 searches).",
            detail: "Brave has no standalone free plan; every plan needs a card and includes about $5 monthly credit (about 1,000 requests). Grab a key from the Brave Search API dashboard.",
            keyUrl: "https://brave.com/search/api/",
          },
          {
            id: "bing",
            label: "Bing (RSS)",
            note: "No key needed. Parses Bing RSS results.",
            detail: "No key or signup. Uses Bing's RSS output; can be throttled under heavy use. An optional Bing Web Search API key can be stored below.",
            keyUrl: "https://www.microsoft.com/en-us/bing/apis/bing-web-search-api",
          },
          {
            id: "ddg",
            label: "DuckDuckGo",
            note: "No key needed. Hidden browser, fetch fallback.",
            detail: "No key or signup. Uses a hidden browser and falls back to the HTML endpoint. DuckDuckGo can answer with a CAPTCHA/202 challenge when it suspects automation; keep another provider enabled as backup.",
            keyUrl: "",
          },
          {
            id: "mojeek",
            label: "Mojeek",
            note: "No key needed. Independent search index.",
            detail: "No key or signup. Uses Mojeek's public web results; a smaller independent index. An optional Mojeek API key can be stored below.",
            keyUrl: "https://www.mojeek.com/services/search/web-search-api",
          },
        ].map((provider) => {
          const enabled = providers.includes(provider.id);
          const expanded = openProvider === provider.id;
          return (
            <div key={provider.id} className="rounded-lg border border-border">
              <div className="flex items-start gap-3 px-3 py-2">
                <input
                  type="checkbox"
                  className="mt-1 accent-[var(--color-accent)]"
                  checked={enabled}
                  aria-label={`Enable ${provider.label}`}
                  onChange={(event) =>
                    setProviders((current) =>
                      event.target.checked
                        ? [...current, provider.id]
                        : current.filter((id) => id !== provider.id),
                    )
                  }
                />
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    className="block w-full text-left text-ink-900 hover:text-accent"
                    onClick={() => setOpenProvider(expanded ? null : provider.id)}
                    aria-expanded={expanded}
                  >
                    {provider.label}
                  </button>
                  <span className="block text-xs text-muted">{provider.note}</span>
                </div>
                <button
                  type="button"
                  className="button-secondary shrink-0"
                  onClick={() => setOpenProvider(expanded ? null : provider.id)}
                >
                  {expanded ? "Hide" : "Settings"}
                </button>
              </div>
              {expanded ? (
                <div className="grid gap-2 border-t border-border bg-surface-secondary px-3 py-2.5">
                  <p className="text-xs text-muted">{provider.detail}</p>
                  {provider.keyUrl ? (
                    <a
                      className="text-xs text-accent underline underline-offset-2 hover:opacity-80"
                      href={provider.keyUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {provider.id === "searxng" ? "SearXNG setup docs" : "Get an API key / docs"}
                    </a>
                  ) : null}
                  {provider.id === "searxng" ? (
                    <div className="grid gap-1.5">
                      <span className="text-xs font-medium text-ink-700">SearXNG URL</span>
                      <div className="flex gap-2">
                        <input
                          value={searxng}
                          onChange={(event) => setSearxng(event.target.value)}
                          placeholder="http://127.0.0.1:8080"
                          className="field min-w-0 flex-1 font-mono"
                        />
                        <button
                          type="button"
                          className="button-secondary shrink-0"
                          disabled={detecting}
                          onClick={detectSearxng}
                        >
                          {detecting ? "Looking..." : "Detect"}
                        </button>
                      </div>
                      {searxngNote ? <span className="block text-xs text-muted">{searxngNote}</span> : null}
                    </div>
                  ) : null}
                  {provider.id === "brave" ? (
                    <label className="grid gap-1.5">
                      <span className="text-xs font-medium text-ink-700">Brave Search API key</span>
                      <input
                        type="password"
                        autoComplete="off"
                        value={braveKey}
                        onChange={(event) => setBraveKey(event.target.value)}
                        placeholder={settings.hasBraveApiKey ? "Saved" : "BSA..."}
                        className="field font-mono"
                      />
                    </label>
                  ) : provider.id === "ddg" ? (
                    <p className="text-xs text-muted">DuckDuckGo has no official public search API key; the hidden-browser/fetch path is used.</p>
                  ) : (
                    <label className="grid gap-1.5">
                      <span className="text-xs font-medium text-ink-700">
                        {provider.id === "searxng" ? "SearXNG API token / basic-auth key" : `${provider.label} API key`} (optional)
                      </span>
                      <input
                        type="password"
                        autoComplete="off"
                        value={providerKeys[provider.id] ?? ""}
                        onChange={(event) =>
                          setProviderKeys((current) => ({ ...current, [provider.id]: event.target.value }))
                        }
                        placeholder={settings.hasSearchProviderKeys?.[provider.id] ? "Saved" : (provider.id === "searxng" ? "optional bearer/basic token" : "optional provider API key")}
                        className="field font-mono"
                      />
                      <span className="text-[11px] text-muted">
                        Saved per provider. Browser/RSS modes work without it; API-capable providers can use it when configured.
                      </span>
                    </label>
                  )}
                </div>
              ) : null}
            </div>
          );
        })}
        <p className="text-xs text-muted">
          Google, Bing, DuckDuckGo and Mojeek need no signup at all. Google can serve a consent wall
          and DuckDuckGo a CAPTCHA, which is why several are enabled at once.
        </p>
        <div className="grid gap-2 rounded-lg border border-border p-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              className="button-secondary"
              disabled={probing || providers.length === 0}
              onClick={testSearch}
            >
              {probing ? "Testing..." : "Test search"}
            </button>
            <span className="min-w-0 flex-1 text-xs text-muted">
              Saves these search settings, then runs one query through each enabled provider.
            </span>
          </div>
          {probes?.map((probe) => (
            <div key={probe.id} className="flex items-baseline gap-2 text-xs">
              <span className={probe.ok ? "text-success" : "text-error"}>
                {probe.ok ? "ok" : "fail"}
              </span>
              <span className="w-20 shrink-0 font-medium text-ink-900">{probe.id}</span>
              <span className="shrink-0 text-muted">
                {probe.results} result{probe.results === 1 ? "" : "s"} in {probe.ms} ms
              </span>
              <span className="min-w-0 flex-1 truncate text-muted" title={probe.detail}>
                {probe.detail}
              </span>
            </div>
          ))}
        </div>
      </div>

      {backend === "cloud" && (
        <div className="grid gap-3">
          <Field
            label="API key"
            hint={
              settings.hasApiKey
                ? "A key is saved. Enter a new one to replace it."
                : "Create one at app.letta.com/settings. Leave empty if you ran `letta login`."
            }
          >
            <input
              type="password"
              autoComplete="off"
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              placeholder={settings.hasApiKey ? "Saved" : "sk-let-..."}
              className="field font-mono"
            />
          </Field>
          <Field label="API base URL" hint="Optional. Leave empty for api.letta.com.">
            <input
              value={apiBaseUrl}
              onChange={(event) => setApiBaseUrl(event.target.value)}
              placeholder="https://api.letta.com"
              className="field font-mono"
            />
          </Field>
        </div>
      )}

      {backend === "remote" && (
        <div className="grid gap-3">
          <Field
            label="Server URL"
            hint="Start one with: letta server --backend local --listen ws://127.0.0.1:4500"
          >
            <input
              value={serverUrl}
              onChange={(event) => setServerUrl(event.target.value)}
              placeholder="ws://127.0.0.1:4500"
              className="field font-mono"
            />
          </Field>
          <Field
            label="Access token"
            hint={
              settings.hasServerToken
                ? "A token is saved. Enter a new one to replace it."
                : "Only needed if the server was started with --ws-auth."
            }
          >
            <input
              type="password"
              autoComplete="off"
              value={serverToken}
              onChange={(event) => setServerToken(event.target.value)}
              placeholder={settings.hasServerToken ? "Saved" : "Optional"}
              className="field font-mono"
            />
          </Field>
        </div>
      )}

      <div className="grid gap-2 rounded-xl border border-border px-3.5 py-3">
        <div>
          <span className="block text-sm font-medium text-ink-900">Game performance mode</span>
          <span className="mt-0.5 block text-xs text-muted">
            Detects popular running games (and heavy GPU use) and pauses/loads out local Strata or
            llama models so games keep their VRAM. Auto holds startup while a game is running and
            unloads the model when a game starts; it resumes after a 20s settle delay.
          </span>
        </div>
        <select
          value={settings.performanceMode}
          onChange={(event) =>
            void saveSettings({
              performanceMode: event.target.value as "auto" | "off" | "always",
            })
          }
          className="field h-8 w-full py-1 text-xs"
          aria-label="Game performance mode"
        >
          <option value="auto">Auto (recommended) - detect games and yield local models</option>
          <option value="off">Off - never yield automatically</option>
          <option value="always">Always - keep local models unloaded (pinned)</option>
        </select>
      </div>

      <div className="flex items-center gap-3 border-t border-border pt-4">
        <div className="min-w-0 flex-1 text-xs" role="status">
          {error ? (
            <span className="text-error">{error}</span>
          ) : saved ? (
            <span className="text-success" role="status">Settings saved.</span>
          ) : !connection || connection.status === "connecting" ? (
            <span className="flex items-center gap-2 text-muted">
              <Spinner className="h-3 w-3" />
              Connecting
            </span>
          ) : connection.status === "ready" ? (
            <span className="inline-flex items-center gap-2 text-success">
              Connected to {formatConnectionDetail(connection.detail, connection.backend)}
              <PhoneLinkButton />
            </span>
          ) : (
            <span className="flex items-start gap-2 text-error">
              <span className="min-w-0 break-words">{connection.error}</span>
              <button type="button" className="shrink-0 underline" onClick={reconnect}>
                Retry
              </button>
            </span>
          )}
        </div>
        <button
          type="button"
          className="button-secondary"
          onClick={() => window.dispatchEvent(new Event("oss-ui-onboarding"))}
          title="Reopen the welcome tour"
        >
          Tour
        </button>
        <button type="button" className="button-secondary" onClick={onClose}>
          Close
        </button>
        <button
          type="submit"
          className="button-primary"
          disabled={!canSave || saving}
          style={saved ? { background: "var(--color-success)", color: "#fff" } : undefined}
        >
          {saving ? "Saving..." : saved ? "Saved" : "Save"}
        </button>
      </div>
    </form>
  );
}

function PresetsPanel({ presets, onSave }: { presets: Preset[]; onSave: (p: Preset[]) => void }) {
  const [items, setItems] = useState(presets);
  const [name, setName] = useState("");
  const [temp, setTemp] = useState("");
  const [max, setMax] = useState("");
  const [sys, setSys] = useState("");
  const [pendingDelete, setPendingDelete] = useState<number | null>(null);

  // Changes save immediately; there is no separate Save step.
  const persist = (next: Preset[]) => {
    setItems(next);
    onSave(next);
  };

  return (
    <div className="mt-4 grid gap-3">
      <div className="grid gap-3 rounded-xl border border-border p-3">
        <Field
          label="Preset name"
          hint="Short name shown in the composer's Presets chip. Presets are one-shot: they clear after the message is sent."
        >
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="e.g. Code reviewer"
            className="field font-mono"
          />
        </Field>
        <div className="flex flex-wrap gap-3">
          <Field label="Temperature">
            <input
              type="number"
              step="0.1"
              min="0"
              max="2"
              value={temp}
              onChange={(event) => setTemp(event.target.value)}
              placeholder="default"
              className="field font-mono"
            />
          </Field>
          <Field label="Max tokens">
            <input
              type="number"
              step="1"
              min="1"
              value={max}
              onChange={(event) => setMax(event.target.value)}
              placeholder="default"
              className="field font-mono"
            />
          </Field>
        </div>
        <Field label="System prompt">
          <textarea
            value={sys}
            onChange={(event) => setSys(event.target.value)}
            placeholder="You are a careful editor..."
            className="field resize-none font-mono"
            rows={4}
          />
        </Field>
        <div className="flex items-center justify-between gap-3 border-t border-border pt-3">
          <button
            type="button"
            className="button-primary"
            disabled={!name.trim()}
            onClick={() => {
              const next = items.filter((item) => item.name !== name.trim());
              next.push({
                name: name.trim(),
                temperature: temp ? Number(temp) : undefined,
                maxTokens: max ? Number(max) : undefined,
                systemPrompt: sys || undefined,
              });
              persist(next);
              setName("");
              setTemp("");
              setMax("");
              setSys("");
            }}
          >
            Add preset
          </button>
          <span className="flex items-center gap-2 text-[11px] text-muted">
            <button
              type="button"
              className="button-secondary h-7 px-2 text-[11px]"
              onClick={() => {
                const existing = new Set(items.map((item) => item.name));
                const missing = DEFAULT_PRESETS.filter((preset) => !existing.has(preset.name)).map(
                  (preset) => ({ ...preset }),
                );
                if (missing.length > 0) persist([...items, ...missing]);
              }}
            >
              Restore built-in presets
            </button>
            Changes save automatically.
          </span>
        </div>
      </div>

      {items.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          {items.map((item, index) => (
            <div
              key={`${item.name}-${index}`}
              className="flex items-start gap-2 rounded-lg border border-border bg-surface-secondary p-2.5"
            >
              <div className="min-w-0 flex-1">
                <span className="block text-xs font-medium text-ink-900">{item.name}</span>
                {item.description ? (
                  <span className="block text-[11px] text-muted">{item.description}</span>
                ) : null}
                {item.systemPrompt || item.temperature !== undefined || item.maxTokens !== undefined ? (
                  <span className="mt-1 block text-[10px] text-muted-light">
                    {[
                      item.temperature !== undefined ? `temp ${item.temperature}` : null,
                      item.maxTokens !== undefined ? `max ${item.maxTokens}` : null,
                      item.systemPrompt ? "custom system prompt" : null,
                    ]
                      .filter(Boolean)
                      .join(" / ")}
                  </span>
                ) : null}
              </div>
              {pendingDelete === index ? (
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    className="button-secondary text-error"
                    onClick={() => {
                      persist(items.filter((_, i) => i !== index));
                      setPendingDelete(null);
                    }}
                  >
                    Delete?
                  </button>
                  <button type="button" className="button-secondary" onClick={() => setPendingDelete(null)}>
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="rounded p-1 text-muted hover:bg-surface-tertiary hover:text-error"
                  title="Remove preset"
                  onClick={() => setPendingDelete(index)}
                >
                  <CloseIcon className="h-3 w-3" />
                </button>
              )}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

const POLICY_OPTIONS: Array<{ value: ToolPolicy; label: string }> = [
  { value: "ask", label: "Ask" },
  { value: "allow", label: "Allow" },
  { value: "deny", label: "Block" },
];

function DeveloperPanel() {
  const developerMode = useAppStore((state) => state.developerMode);
  const settings = useAppStore((state) => state.settings);
  const saveSettings = useAppStore((state) => state.saveSettings);
  const showConsole = Boolean(settings?.showCommandConsole);
  return (
    <div className="mt-4 grid gap-2">
      <label className="mb-1 flex cursor-pointer items-start gap-2 rounded-lg border border-border bg-surface-secondary px-3 py-2 text-sm text-ink-800">
        <input
          type="checkbox"
          className="mt-0.5 accent-[var(--color-accent)]"
          checked={developerMode}
          onChange={(event) => useAppStore.getState().setDeveloperMode(event.target.checked)}
        />
        <span>
          <span className="block font-medium">Developer mode</span>
          <span className="mt-0.5 block text-[11px] leading-snug text-muted">
            Shows an Inspect button at the bottom-left. Click it, then click any UI element to see its React
            component, source file and line. Click a source file to open it in the Files pane.
          </span>
        </span>
      </label>
      <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-border bg-surface-secondary px-3 py-2 text-sm text-ink-800">
        <input
          type="checkbox"
          className="mt-0.5 accent-[var(--color-accent)]"
          checked={showConsole}
          onChange={(event) => void saveSettings({ showCommandConsole: event.target.checked })}
        />
        <span>
          <span className="block font-medium">Show in-app command console</span>
          <span className="mt-0.5 block text-[11px] leading-snug text-muted">
            Shows hidden background commands and shell tool output in the left-center overlay console.
            Off by default; command output remains available in tool history and files either way.
          </span>
        </span>
      </label>
    </div>
  );
}

function PermissionsPanel({ policies }: { policies: Record<string, ToolPolicy> }) {
  const saveSettings = useAppStore((state) => state.saveSettings);
  const tools = [...new Set([...KNOWN_TOOLS, ...Object.keys(policies)])].sort();

  const setPolicy = (tool: string, value: ToolPolicy) => {
    const next = { ...policies };
    if (value === "ask") delete next[tool];
    else next[tool] = value;
    void saveSettings({ toolPolicies: next });
  };

  return (
    <div className="mt-4 grid gap-2">
      <p className="text-xs text-muted">
        Write and run tools ask by default. Reading a file, searching, or sending a message does
        not, because a prompt for those trains you to approve without reading. Any tool can be
        overridden here, and a blocked tool is refused with a message the agent can act on.
      </p>
      {tools.map((tool) => {
        const critical = isCriticalTool(tool);
        const value = policies[tool] ?? (critical ? "ask" : "allow");
        return (
          <div
            key={tool}
            className="flex items-center gap-2 rounded-lg border border-border bg-surface-secondary px-3 py-2"
          >
            <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink-800">
              {tool}
              {policies[tool] === undefined ? (
                <span className="ml-1 text-[10px] text-muted">default</span>
              ) : null}
            </span>
            <div className="flex gap-0.5 rounded-full bg-surface-tertiary p-0.5">
              {POLICY_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setPolicy(tool, option.value)}
                  className={`rounded-full px-2 py-0.5 text-[11px] ${
                    value === option.value
                      ? "bg-accent text-brand-content"
                      : "text-muted hover:text-ink-800"
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}


type VoiceOption = { name: string; language: string; style: string; description: string };

type VoiceBackend = {
  id: string;
  label: string;
  note: string;
  default_voice: string;
  styles: string[];
  voices: VoiceOption[];
  available: boolean;
};

type VoiceSettingsState = {
  wake_name?: string;
  backend: string;
  voice: string;
  style: string;
  speed: number;
  loaded: boolean;
  loading: boolean;
  loadedVoice: string;
  loadedBackends: Array<{ backend: string; voice: string }>;
  loadError: string;
  backends: VoiceBackend[];
};

type VoiceTimingKey =
  | "voicePauseMs"
  | "voiceNoSpeechMs"
  | "voiceMaxRecordMs"
  | "voiceFollowupMs"
  | "voiceRmsThreshold";

function timingSeconds(ms: number): string {
  return String(Number((ms / 1000).toFixed(2)));
}

/** User-tunable voice capture timings and sensitivity (stored in app settings). */
function VoiceTimingSettings() {
  const settings = useAppStore((state) => state.settings);
  const saveSettings = useAppStore((state) => state.saveSettings);
  const [pause, setPause] = useState(() => timingSeconds(settings?.voicePauseMs ?? 3000));
  const [noSpeech, setNoSpeech] = useState(() => timingSeconds(settings?.voiceNoSpeechMs ?? 9000));
  const [maxRecord, setMaxRecord] = useState(() => timingSeconds(settings?.voiceMaxRecordMs ?? 60000));
  const [followup, setFollowup] = useState(() => timingSeconds(settings?.voiceFollowupMs ?? 15000));
  const [threshold, setThreshold] = useState(() => String(settings?.voiceRmsThreshold ?? 0.012));

  useEffect(() => {
    setPause(timingSeconds(settings?.voicePauseMs ?? 3000));
    setNoSpeech(timingSeconds(settings?.voiceNoSpeechMs ?? 9000));
    setMaxRecord(timingSeconds(settings?.voiceMaxRecordMs ?? 60000));
    setFollowup(timingSeconds(settings?.voiceFollowupMs ?? 15000));
    setThreshold(String(settings?.voiceRmsThreshold ?? 0.012));
  }, [
    settings?.voicePauseMs,
    settings?.voiceNoSpeechMs,
    settings?.voiceMaxRecordMs,
    settings?.voiceFollowupMs,
    settings?.voiceRmsThreshold,
  ]);

  const commit = (
    key: VoiceTimingKey,
    raw: string,
    min: number,
    max: number,
    scale: number,
    fallback: number,
    setter: (value: string) => void,
  ) => {
    const parsed = Number(raw);
    const value = Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
    const stored = key === "voiceRmsThreshold" ? Number(value.toFixed(3)) : Math.round(value * scale);
    setter(key === "voiceRmsThreshold" ? String(stored) : timingSeconds(stored));
    void saveSettings({ [key]: stored });
  };

  const row = (
    label: string,
    hint: string,
    value: string,
    setter: (value: string) => void,
    key: VoiceTimingKey,
    min: number,
    max: number,
    step: number,
    scale: number,
    fallback: number,
    unit: string,
  ) => (
    <Field label={label} hint={hint}>
      <div className="flex items-center gap-2">
        <input
          type="number"
          className="field min-w-0 flex-1 font-mono"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(event) => setter(event.target.value)}
          onBlur={(event) => commit(key, event.target.value, min, max, scale, fallback, setter)}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
        />
        <span className="w-14 shrink-0 text-[11px] text-muted">{unit}</span>
      </div>
    </Field>
  );

  return (
    <details className="group rounded-xl border border-border bg-surface p-3">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 [&::-webkit-details-marker]:hidden">
        <span>
          <span className="block text-sm font-semibold text-ink-900">Voice capture timing &amp; sensitivity</span>
          <span className="mt-0.5 block text-[11px] leading-snug text-muted">
            Pause before transcription, silence reset, phrase length, wake follow-up and mic threshold.
          </span>
        </span>
        <span className="shrink-0 text-xs text-muted transition-transform group-open:rotate-180" aria-hidden="true">
          &#9662;
        </span>
      </summary>
      <div className="mt-3 grid gap-3 border-t border-border pt-3">
      {row(
        "Pause before transcription",
        "Silence after you stop speaking before the phrase is transcribed and sent. Lower feels faster; higher gives you more time to pause.",
        pause,
        setPause,
        "voicePauseMs",
        0.8,
        10,
        0.1,
        1000,
        3,
        "seconds",
      )}
      {row(
        "No-speech reset",
        "If nothing is said for this long, the segment is discarded and listening restarts.",
        noSpeech,
        setNoSpeech,
        "voiceNoSpeechMs",
        3,
        30,
        1,
        1000,
        9,
        "seconds",
      )}
      {row(
        "Maximum phrase length",
        "A single spoken phrase is sent automatically when it reaches this length.",
        maxRecord,
        setMaxRecord,
        "voiceMaxRecordMs",
        15,
        180,
        5,
        1000,
        60,
        "seconds",
      )}
      {row(
        "Wake follow-up window",
        "After saying the wake word, how long follow-up speech is accepted without repeating it.",
        followup,
        setFollowup,
        "voiceFollowupMs",
        5,
        60,
        1,
        1000,
        15,
        "seconds",
      )}
      {row(
        "Speech threshold (RMS)",
        "How loud the mic must be to count as speech. Lower is more sensitive; raise it if background noise triggers recording.",
        threshold,
        setThreshold,
        "voiceRmsThreshold",
        0.004,
        0.06,
        0.002,
        1,
        0.012,
        "RMS",
      )}
        <p className="text-[10px] leading-relaxed text-muted-light">
          Defaults: 3s pause before transcription, 9s no-speech reset, 60s maximum phrase, 15s wake follow-up,
          RMS 0.012. Changes apply to the next spoken phrase.
        </p>
      </div>
    </details>
  );
}

function VoicePanel() {
  const appSettings = useAppStore((state) => state.settings);
  const [reloadingModel, setReloadingModel] = useState(false);
  const [data, setData] = useState<VoiceSettingsState | null>(null);
  const [backend, setBackend] = useState("phonon");
  const [voice, setVoice] = useState("");
  const [style, setStyle] = useState("");
  const [speed, setSpeed] = useState(1);
  const [speedText, setSpeedText] = useState("1");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [stoppingVoice, setStoppingVoice] = useState(false);
  const [wakeName, setWakeName] = useState("");
  const [testing, setTesting] = useState(false);
  const agentName = useAppStore((state) => state.agents.find((item) => item.id === state.agentId)?.name?.trim() || "Agent");
  const [playing, setPlaying] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const audioSourceRef = useRef<AudioBufferSourceNode | null>(null);

  const apply = (payload: VoiceSettingsState) => {
    setData(payload);
    setBackend(payload.backend);
    setVoice(payload.voice);
    setWakeName(payload.wake_name || "");
    setStyle(payload.style || "");
    setSpeed(Number(payload.speed) || 1);
    setSpeedText(String(Number(payload.speed) || 1));
  };

  const refreshStatus = async () => {
    try {
      const latest = await window.bridge.getVoiceSettings();
      setData((current) =>
        current
          ? {
              ...current,
              loaded: latest.loaded,
              loading: latest.loading,
              loadedVoice: latest.loadedVoice,
              loadedBackends: latest.loadedBackends,
              loadError: latest.loadError,
            }
          : latest,
      );
      setNote((current) => {
        if (!current.startsWith("Saved. Loading")) return current;
        if (latest.loaded) return "Voice model loaded and ready.";
        if (latest.loadError) return "";
        if (!latest.loading) return "Voice model is not loaded.";
        return current;
      });
    } catch {
      // keep the status we have; the panel already shows a load error if the service is down
    }
  };

  useEffect(() => {
    let cancelled = false;
    window.bridge
      .getVoiceSettings()
      .then((payload) => {
        if (!cancelled) apply(payload);
      })
      .catch((failure: unknown) => {
        if (!cancelled) setError(failure instanceof Error ? failure.message : String(failure));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    const timer = window.setInterval(() => void refreshStatus(), 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      try {
        audioSourceRef.current?.stop();
      } catch {
        // already stopped
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const meta = data?.backends.find((item) => item.id === backend) ?? null;
  const selectedVoice = meta?.voices.find((item) => item.name === voice) ?? null;

  const chooseBackend = (id: string) => {
    setBackend(id);
    const next = data?.backends.find((item) => item.id === id);
    if (next) {
      setVoice(next.default_voice);
      setStyle("");
      setNote(next.note);
    }
    setError(null);
  };

  const saveVoice = async (): Promise<boolean> => {
    setSaving(true);
    setError(null);
    try {
      const parsedSpeed = Number(speedText);
      const speedValue = Number.isFinite(parsedSpeed) && parsedSpeed >= 0.5 && parsedSpeed <= 2 ? parsedSpeed : speed;
      const updated = await window.bridge.setVoiceSettings({
        backend,
        voice,
        style,
        speed: speedValue,
        wake_name: wakeName.trim(),
      });
      apply(updated);
      await useAppStore.getState().saveSettings({ voiceWakeName: wakeName.trim() });
      setNote("Saved. Loading the voice in the preview service...");
      void refreshStatus();
      return true;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const stopVoice = async () => {
    setStoppingVoice(true);
    setError(null);
    try {
      audioSourceRef.current?.stop();
    } catch {
      // already stopped
    }
    audioSourceRef.current = null;
    setPlaying(false);
    try {
      const result = await window.bridge.stopVoice();
      if (!result.ok) throw new Error(result.error || "Could not stop voice");
      await refreshStatus();
      setNote("Voice TTS stopped.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setStoppingVoice(false);
    }
  };

  const testVoice = async () => {
    // Unlock audio in the click itself: subsequent playback happens after an async
    // save/test round-trip, which browsers other than a direct gesture may block.
    if (!audioCtxRef.current) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      audioCtxRef.current = Ctor ? new Ctor() : new AudioContext();
    }
    void audioCtxRef.current.resume().catch(() => undefined);
    setTesting(true);
    setError(null);
    setNote("");
    try {
      if (!(await saveVoice())) return;
      const result = await window.bridge.testVoice();
      if (!result.ok) throw new Error(result.error || "Voice test failed");
      const ratio = result.elapsedMs && result.audioMs ? (result.audioMs / result.elapsedMs).toFixed(1) : null;
      const audioSec = (result.audioMs ?? 0) / 1000;
      const elapsedSec = (result.elapsedMs ?? 0) / 1000;
      const audioPart = audioSec > 0 && audioSec < 120 ? `${audioSec.toFixed(1)}s audio in ` : "";
      setNote(
        `Voice test OK: ${result.backend}/${result.voice} - ${audioPart}${elapsedSec.toFixed(1)}s${ratio ? ` (${ratio}x realtime)` : ""} - playing sample`,
      );
      if (result.audioBase64) {
        try {
          const ctx = audioCtxRef.current;
          const binary = atob(result.audioBase64);
          const bytes = new Uint8Array(binary.length);
          for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
          const buffer = await ctx.decodeAudioData(bytes.buffer);
          try {
            audioSourceRef.current?.stop();
          } catch {
            // already stopped
          }
          const source = ctx.createBufferSource();
          source.buffer = buffer;
          source.connect(ctx.destination);
          source.onended = () => setPlaying(false);
          audioSourceRef.current = source;
          setPlaying(true);
          source.start();
        } catch (playFailure) {
          setPlaying(false);
          setError(`Test clip generated but playback failed: ${playFailure instanceof Error ? playFailure.message : String(playFailure)}`);
        }
      }
      void refreshStatus();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setTesting(false);
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="mt-4 flex justify-center py-8">
        <Spinner className="h-5 w-5 text-muted" />
      </div>
    );
  }

  if (!data) {
    return (
      <div className="mt-4 rounded-xl border border-border p-4 text-sm text-error" role="alert">
        {error ?? "Could not read voice settings."}
      </div>
    );
  }

  const providerName = (meta?.label ?? data.backend).replace(/\s*\([^)]*\)\s*$/, "");
  const voiceLabel = selectedVoice ? `${selectedVoice.name} - ${selectedVoice.language}` : data.voice;
  const statusWord = data.loading ? "LOADING" : data.loaded ? "LOADED" : "NOT LOADED";
  const loadedText = `${statusWord} - ${providerName} / ${voiceLabel}`;
  const loadedDot = data.loading ? "#f4df56" : data.loaded ? "#6ee7a8" : "#7f8b93";
  const effectiveWake = (wakeName.trim() || agentName || "Dev").replace(/^(?:hey|hay)\s+/i, "");
  const effectiveWakeShort = effectiveWake.split(/\s+/)[0] || effectiveWake;

  return (
    <div className="mt-4 grid gap-4">
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border px-3 py-2 text-xs">
        <span className="inline-block h-2 w-2 rounded-full" style={{ background: loadedDot }} />
        <span className="font-medium text-ink-800">{loadedText}</span>
        {data.loadedBackends.length > 0 ? (
          <span className="text-muted">
            Loaded: {data.loadedBackends.map((item) => item.backend).join(", ")}
          </span>
        ) : null}
        <button
          type="button"
          className="button-secondary ml-auto h-7 px-2.5 text-[11px]"
          disabled={saving || testing || stoppingVoice || (data.loading && !data.loaded)}
          onClick={() => (data.loaded ? void stopVoice() : void saveVoice())}
        >
          {saving || stoppingVoice || data.loading ? <Spinner className="h-3 w-3" /> : null}
          {data.loaded ? (stoppingVoice ? "Stopping..." : "Stop TTS") : data.loading ? "Downloading / loading..." : "Start / download TTS"}
        </button>
      </div>
      {data.loading ? (
        <div className="-mt-2 h-1 overflow-hidden rounded-full bg-surface-tertiary">
          <div className="console-progress h-full w-1/2 rounded-full bg-accent" />
        </div>
      ) : null}
      {data.loadError ? (
        <p className="text-xs text-error" role="alert">
          Last load error: {data.loadError}
        </p>
      ) : null}
      <p className="text-xs text-muted">
        Choose the CPU text-to-speech model used by desktop voice mode, the speaker buttons, and the
        phone portal. Changes are saved to the portal voice service. No voice model files are bundled
        with OSS-UI; engines download their weights on demand when you start them, so the first start
        can take a while. Models are ordered from most recommended to least.
      </p>
      <MicrophoneTester />
      <Field label="Voice model" hint={meta?.note}>
        <select className="field" value={backend} onChange={(event) => chooseBackend(event.target.value)}>
          {data.backends.map((item, index) => (
            <option key={item.id} value={item.id}>
              {item.label}{index === 0 ? " - Recommended" : ""}
            </option>
          ))}
        </select>
      </Field>
      <Field
        label="Voice (language - style)"
        hint={selectedVoice ? selectedVoice.language : undefined}
      >
        <select className="field" value={voice} onChange={(event) => setVoice(event.target.value)}>
          {(meta?.voices ?? []).map((item) => (
            <option key={item.name} value={item.name}>
              {item.name} - {item.language} - {item.style}
            </option>
          ))}
        </select>
      </Field>
      {selectedVoice ? (
        <p className="-mt-2 text-xs text-muted">{selectedVoice.description || selectedVoice.style}</p>
      ) : null}
      <Field
        label="Voice name (wake word)"
        hint={`Default is the agent name: ${agentName}. A multi-word name also answers to the short first word.`}
      >
        <input
          className="field"
          value={wakeName}
          onChange={(event) => setWakeName(event.target.value.slice(0, 64))}
          placeholder={agentName}
          spellCheck={false}
        />
      </Field>
      <p className="-mt-2 text-xs text-muted">
        Wake phrase: <span className="font-mono text-ink-800">Hey {effectiveWakeShort}</span>
        {effectiveWake.toLowerCase() !== effectiveWakeShort.toLowerCase()
          ? ` (full voice name: ${effectiveWake})`
          : ""}
      </p>
      {meta && meta.styles.length > 1 ? (
        <Field label="Speaking style">
          <select className="field" value={style} onChange={(event) => setStyle(event.target.value)}>
            {meta.styles.map((name) => (
              <option key={name} value={name}>
                {name || "default"}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      <Field label="Speed" hint="0.5x to 2.0x speaking rate. Kokoro and Libra use it natively; Phonon/Piper/Pocket are adjusted with ffmpeg atempo.">
        <input
          type="number"
          min={0.5}
          max={2}
          step={0.05}
          value={speedText}
          onChange={(event) => setSpeedText(event.target.value)}
          onBlur={() => {
            const parsed = Number(speedText);
            const next = Number.isFinite(parsed) && parsed >= 0.5 && parsed <= 2 ? parsed : 1;
            setSpeed(next);
            setSpeedText(String(next));
          }}
          className="field font-mono"
        />
      </Field>
      <VoiceTimingSettings />
      <div className="rounded-xl border border-border bg-surface-secondary p-3">
        <label className="flex cursor-pointer items-start gap-2 text-sm text-ink-800">
          <input
            type="checkbox"
            className="mt-0.5 accent-[var(--color-accent)]"
            checked={Boolean(appSettings?.voiceNoThink)}
            disabled={reloadingModel}
            onChange={(event) => {
              const on = event.target.checked;
              const current = useAppStore.getState().settings;
              const restore = current?.voiceRestoreLevel ?? current?.reasoningLevel ?? "";
              const activeModel = current?.lastModel ?? "";
              const apiModel = Boolean(
                activeModel &&
                  activeModel.includes("/") &&
                  !["llama.cpp", "llama-cpp", "ollama", "lmstudio", "openai-compatible"].includes(
                    activeModel.slice(0, activeModel.indexOf("/")),
                  ),
              );
              setReloadingModel(true);
              if (apiModel) {
                setNote(on ? "Enabling voice mode thinking off for API turns..." : "Restoring API voice thinking...");
                void useAppStore
                  .getState()
                  .saveSettings(
                    on
                      ? { voiceNoThink: true, voiceRestoreLevel: restore, reasoningLevel: "none" }
                      : { voiceNoThink: false, reasoningLevel: restore },
                  )
                  .then(() =>
                    setNote(
                      on
                        ? "Voice mode: thinking off for API turns (reasoning effort none where supported)."
                        : "Voice mode: API thinking restored to your Thinking setting.",
                    ),
                  )
                  .catch((failure: unknown) =>
                    setNote(failure instanceof Error ? failure.message : String(failure)),
                  )
                  .finally(() => setReloadingModel(false));
                return;
              }
              setNote(on ? "Reloading local model without thinking..." : "Reloading local model with your saved thinking level...");
              void useAppStore
                .getState()
                .saveSettings(
                  on
                    ? { voiceNoThink: true, voiceRestoreLevel: restore, reasoningLevel: "none" }
                    : { voiceNoThink: false, reasoningLevel: restore },
                )
                .then(async () => await window.bridge.applyReasoningLevel())
                .then((result) => {
                  setNote(
                    result.ok
                      ? on
                        ? "Voice mode: thinking is off (model reloaded)."
                        : "Voice mode: thinking restored (model reloaded)."
                      : result.error ?? "Could not reload the model",
                  );
                })
                .catch((failure: unknown) =>
                  setNote(failure instanceof Error ? failure.message : String(failure)),
                )
                .finally(() => setReloadingModel(false));
            }}
          />
          <span>
            <span className="block font-medium">Voice mode: thinking off</span>
            <span className="mt-0.5 block text-xs leading-snug text-muted">
              Toggling reloads a local model once with reasoning disabled (llama.cpp --reasoning off /
              Strata --thinking off). In API mode it does not reload anything; voice turns send
              reasoning effort <span className="font-mono">none</span> to reasoning-capable API models
              instead (where the provider supports disabling reasoning).
            </span>
          </span>
        </label>
      </div>
      {note ? <p className="text-xs text-muted">{note}</p> : null}
      {error ? (
        <p className="text-xs text-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        <button type="button" className="button-primary" disabled={saving || testing} onClick={() => void saveVoice()}>
          {saving && !testing ? <Spinner className="h-3.5 w-3.5" /> : null}
          Save voice
        </button>
        <button type="button" className="button-secondary" disabled={saving || testing} onClick={() => void testVoice()}>
          {testing ? <Spinner className="h-3.5 w-3.5" /> : null}
          {testing ? "Testing..." : playing ? "Playing..." : "Test voice"}
        </button>
      </div>
    </div>
  );
}

type UsageModelRowView = {
  model: string;
  provider: string;
  turns: number;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  totalTokens: number;
};

type UsageTurnView = {
  ts: number;
  conversationId: string;
  model: string;
  provider: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  costUsd: number;
};

type ProviderUsageView = {
  id: string;
  name: string;
  connected: boolean;
  fetchedAt: number;
  keyUsageUsd: number | null;
  keyLimitUsd: number | null;
  keyRemainingUsd: number | null;
  keyUsageDailyUsd: number | null;
  keyUsageWeeklyUsd: number | null;
  keyUsageMonthlyUsd: number | null;
  accountTotalCreditsUsd: number | null;
  accountTotalUsageUsd: number | null;
  accountRemainingUsd: number | null;
  byokUsageUsd: number | null;
  isFreeTier: boolean | null;
  error?: string;
};

type UsageSummaryView = {
  month: string;
  monthUsd: number;
  todayUsd: number;
  budgetUsd: number;
  percent: number;
  level: "ok" | "warn70" | "warn85" | "warn95" | "over";
  projectedUsd: number;
  turns: number;
  monthInputTokens: number;
  monthOutputTokens: number;
  monthCacheReadTokens: number;
  monthCacheWriteTokens: number;
  monthReasoningTokens: number;
  monthTotalTokens: number;
  allTimeUsd: number;
  allTimeTurns: number;
  allTimeTotalTokens: number;
  byModel: UsageModelRowView[];
  recent: UsageTurnView[];
  providers: ProviderUsageView[];
};

const USAGE_LEVELS: Record<string, { text: string; color: string }> = {
  ok: { text: "Within budget", color: "text-success" },
  warn70: { text: "70% of monthly API budget used", color: "text-warning" },
  warn85: { text: "85% of monthly API budget used", color: "text-warning" },
  warn95: { text: "95% of monthly API budget used", color: "text-error" },
  over: { text: "Monthly API budget exceeded", color: "text-error" },
};

function usageTokens(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value <= 0) return "0";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(Math.round(value));
}

function usageMoney(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "-";
  if (value > 0 && value < 1) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(2)}`;
}

/** API usage: scanned from per-response transcript metadata and provider billing endpoints. */
function UsagePanel({ budget, onBudget }: { budget: number; onBudget: (next: number) => void }) {
  const [summary, setSummary] = useState<UsageSummaryView | null>(null);
  const [budgetText, setBudgetText] = useState(String(budget));
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = async (limit = budget) => {
    try {
      setLoading(true);
      setError(null);
      setSummary((await window.bridge.getUsageSummary(limit)) as UsageSummaryView);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const timer = window.setTimeout(() => void load(budget), 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [budget]);

  const saveBudget = () => {
    const next = Math.max(0, Number(budgetText) || 0);
    onBudget(next);
    void load(next);
  };

  const level = USAGE_LEVELS[summary?.level ?? "ok"] ?? USAGE_LEVELS.ok;
  const openrouter = summary?.providers.find((provider) => provider.id === "openrouter" && provider.connected);

  return (
    <div className="mt-4 grid gap-4 text-sm">
      <p className="text-xs text-muted">
        API token counts and costs are read from each assistant response's provider usage metadata in the local
        conversation transcripts. Account balance is read live from the connected provider when available. Local
        models (llama.cpp, Strata, Ollama) cost $0 and are excluded from API totals.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1">
          <span className="text-xs font-medium text-ink-700">Monthly budget (USD)</span>
          <input
            type="number"
            min={0}
            step={5}
            value={budgetText}
            onChange={(event) => setBudgetText(event.target.value)}
            className="field w-32 font-mono"
          />
        </label>
        <button type="button" className="button-secondary" onClick={saveBudget}>
          Save budget
        </button>
        <button type="button" className="button-secondary" onClick={() => void load()} disabled={loading}>
          {loading ? "Refreshing..." : "Refresh"}
        </button>
      </div>
      {error ? <p className="text-xs text-error">{error}</p> : null}
      {!summary ? (
        <div className="flex items-center gap-2 text-xs text-muted"><Spinner className="h-4 w-4" /> Loading usage...</div>
      ) : (
        <>
          <div className="rounded-xl border border-border bg-surface-secondary p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div className="text-lg font-semibold tabular-nums text-ink-900">
                {usageMoney(summary.monthUsd)}{" "}
                <span className="text-xs font-normal text-muted">
                  of {usageMoney(summary.budgetUsd)} this month ({summary.month})
                </span>
              </div>
              <span className={`text-xs font-medium ${level.color}`}>{level.text}</span>
            </div>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-surface-tertiary">
              <div
                className={`h-full rounded-full transition-[width] duration-300 ${summary.level === "ok" ? "bg-success" : summary.level === "over" ? "bg-error" : "bg-warning"}`}
                style={{ width: `${Math.max(0, Math.min(100, summary.percent))}%` }}
              />
            </div>
            <div className="mt-2 flex flex-wrap gap-4 text-xs text-muted">
              <span>{summary.percent.toFixed(1)}% used</span>
              <span>Today: {usageMoney(summary.todayUsd)}</span>
              <span>Projected month: {usageMoney(summary.projectedUsd)}</span>
              <span>{summary.turns} API response{summary.turns === 1 ? "" : "s"} this month</span>
              <span>All time: {usageMoney(summary.allTimeUsd)} - {summary.allTimeTurns} responses</span>
            </div>
            {summary.level !== "ok" ? (
              <p className={`mt-2 text-xs ${summary.level === "over" || summary.level === "warn95" ? "text-error" : "text-warning"}`}>
                {summary.level === "over"
                  ? "Budget exceeded - consider switching to a local model until next month."
                  : "Approaching the monthly API budget. Check Settings > Providers for a local option."}
              </p>
            ) : null}
          </div>

          {openrouter ? (
            <div className="rounded-xl border border-border bg-surface-secondary p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-xs font-semibold text-ink-900">OpenRouter account</h3>
                <span className="text-[10px] text-muted">
                  live - updated {new Date(openrouter.fetchedAt).toLocaleTimeString()}
                </span>
              </div>
              {openrouter.error ? (
                <p className="mt-2 text-xs text-error">{openrouter.error}</p>
              ) : (
                <>
                  <div className="mt-2 grid gap-2 sm:grid-cols-3">
                    <div className="rounded-lg border border-border bg-surface p-2">
                      <div className="text-[10px] uppercase tracking-wide text-muted">Account remaining</div>
                      <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-accent">
                        {usageMoney(openrouter.accountRemainingUsd)}
                      </div>
                      <div className="text-[10px] text-muted">
                        {usageMoney(openrouter.accountTotalUsageUsd)} used of{" "}
                        {usageMoney(openrouter.accountTotalCreditsUsd)} credits
                      </div>
                    </div>
                    <div className="rounded-lg border border-border bg-surface p-2">
                      <div className="text-[10px] uppercase tracking-wide text-muted">This API key</div>
                      <div className="mt-0.5 font-mono text-sm tabular-nums text-ink-900">
                        {usageMoney(openrouter.keyUsageUsd)}
                      </div>
                      <div className="text-[10px] text-muted">
                        limit {usageMoney(openrouter.keyLimitUsd)} - remaining{" "}
                        {usageMoney(openrouter.keyRemainingUsd)}
                      </div>
                    </div>
                    <div className="rounded-lg border border-border bg-surface p-2">
                      <div className="text-[10px] uppercase tracking-wide text-muted">Key usage</div>
                      <div className="mt-0.5 font-mono text-[11px] tabular-nums text-ink-800">
                        day {usageMoney(openrouter.keyUsageDailyUsd)} - week {usageMoney(openrouter.keyUsageWeeklyUsd)}
                      </div>
                      <div className="font-mono text-[11px] tabular-nums text-ink-800">
                        month {usageMoney(openrouter.keyUsageMonthlyUsd)}
                      </div>
                    </div>
                  </div>
                  <p className="mt-2 text-[10px] text-muted">
                    Account remaining/credits come from OpenRouter's credits endpoint; key spend/limit from the key
                    endpoint. BYOK usage: {usageMoney(openrouter.byokUsageUsd)}.
                  </p>
                </>
              )}
            </div>
          ) : null}

          <div className="rounded-xl border border-border bg-surface-secondary p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-xs font-semibold text-ink-900">API tokens this month</h3>
              <span className="font-mono text-[11px] text-accent">
                {usageTokens(summary.monthTotalTokens)} total
              </span>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-5">
              <div><div className="text-[10px] uppercase text-muted">Input</div><div className="font-mono tabular-nums text-ink-800">{usageTokens(summary.monthInputTokens)}</div></div>
              <div><div className="text-[10px] uppercase text-muted">Output</div><div className="font-mono tabular-nums text-ink-800">{usageTokens(summary.monthOutputTokens)}</div></div>
              <div><div className="text-[10px] uppercase text-muted">Cache read</div><div className="font-mono tabular-nums text-ink-800">{usageTokens(summary.monthCacheReadTokens)}</div></div>
              <div><div className="text-[10px] uppercase text-muted">Cache write</div><div className="font-mono tabular-nums text-ink-800">{usageTokens(summary.monthCacheWriteTokens)}</div></div>
              <div><div className="text-[10px] uppercase text-muted">Reasoning</div><div className="font-mono tabular-nums text-ink-800">{usageTokens(summary.monthReasoningTokens)}</div></div>
            </div>
            <p className="mt-2 text-[10px] text-muted">
              All-time API tokens: {usageTokens(summary.allTimeTotalTokens)} - all-time cost:{" "}
              {usageMoney(summary.allTimeUsd)}.
            </p>
          </div>

          {summary.byModel.length > 0 ? (
            <div>
              <div className="mb-1 text-xs font-medium text-ink-700">API cost by model this month</div>
              <div className="overflow-x-auto rounded-xl border border-border">
                <table className="w-full text-xs">
                  <thead className="bg-surface-secondary text-left text-muted">
                    <tr>
                      <th className="px-3 py-1.5">Model</th>
                      <th className="px-3 py-1.5">Provider</th>
                      <th className="px-3 py-1.5 text-right">Calls</th>
                      <th className="px-3 py-1.5 text-right">In</th>
                      <th className="px-3 py-1.5 text-right">Out</th>
                      <th className="px-3 py-1.5 text-right">Cache</th>
                      <th className="px-3 py-1.5 text-right">Total tokens</th>
                      <th className="px-3 py-1.5 text-right">Cost</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.byModel.map((row) => (
                      <tr key={`${row.provider}:${row.model}`} className="border-t border-border">
                        <td className="break-all px-3 py-1.5 font-mono">{row.model}</td>
                        <td className="px-3 py-1.5 text-muted">{row.provider}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{row.turns}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{usageTokens(row.inputTokens)}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{usageTokens(row.outputTokens)}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{usageTokens(row.cacheReadTokens)}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{usageTokens(row.totalTokens)}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{usageMoney(row.costUsd)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <p className="text-xs text-muted">No billed API responses recorded this month.</p>
          )}

          {summary.recent.length > 0 ? (
            <div>
              <div className="mb-1 text-xs font-medium text-ink-700">Recent API responses</div>
              <div className="max-h-72 overflow-auto rounded-xl border border-border">
                <table className="w-full text-[11px]">
                  <thead className="sticky top-0 bg-surface-secondary text-left text-muted">
                    <tr>
                      <th className="px-3 py-1.5">Time</th>
                      <th className="px-3 py-1.5">Model</th>
                      <th className="px-3 py-1.5 text-right">In</th>
                      <th className="px-3 py-1.5 text-right">Out</th>
                      <th className="px-3 py-1.5 text-right">Cache</th>
                      <th className="px-3 py-1.5 text-right">Total</th>
                      <th className="px-3 py-1.5 text-right">Cost</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.recent.map((turn, index) => (
                      <tr key={`${turn.ts}:${index}`} className="border-t border-border">
                        <td className="whitespace-nowrap px-3 py-1.5 text-muted">
                          {new Date(turn.ts).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                        </td>
                        <td className="break-all px-3 py-1.5 font-mono">{turn.model}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{usageTokens(turn.inputTokens)}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{usageTokens(turn.outputTokens)}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{usageTokens(turn.cacheReadTokens)}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{usageTokens(turn.totalTokens)}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{usageMoney(turn.costUsd)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

/** Where Dev Local's THE WIRE messages are sent in the cloud. */

function DurationDropdown({
  disabled,
  onSelect,
}: {
  disabled?: boolean;
  onSelect: (seconds: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<{ left: number; top: number; width: number } | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const options: Array<[number, string]> = [
    [3600, "1 hour"],
    [86400, "1 day"],
    [604800, "1 week"],
    [2592000, "1 month"],
  ];
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      if (rootRef.current?.contains(event.target) || menuRef.current?.contains(event.target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    const onViewport = () => setOpen(false);
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onViewport);
    window.addEventListener("scroll", onViewport, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", onViewport);
      window.removeEventListener("scroll", onViewport, true);
    };
  }, [open]);
  return (
    <div ref={rootRef} className="relative w-full">
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="button-secondary relative h-8 w-full justify-center text-xs text-muted"
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          setAnchor({ left: rect.left, top: rect.bottom + 4, width: rect.width });
          setOpen((value) => !value);
        }}
      >
        Select access time
        <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[10px] text-muted">?</span>
      </button>
      {open && anchor
        ? createPortal(
            <div
              ref={menuRef}
              role="listbox"
              className="fixed z-[9999] overflow-hidden rounded-lg border border-border bg-surface shadow-elevated"
              style={{ left: anchor.left, top: anchor.top, width: anchor.width }}
            >
              {options.map(([seconds, label]) => (
                <button
                  key={seconds}
                  type="button"
                  role="option"
                  aria-selected={false}
                  className="block w-full px-3 py-2 text-center text-xs text-ink-800 transition-colors hover:bg-surface-tertiary hover:text-accent"
                  onClick={() => {
                    setOpen(false);
                    onSelect(seconds);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

function durationText(seconds?: number | null): string {
  const value = Number(seconds || 3600);
  if (value >= 2592000) return "1 month";
  if (value >= 604800) return "1 week";
  if (value >= 86400) return "1 day";
  return "1 hour";
}

function RemotePanel() {
  const [state, setState] = useState<RemoteHostState | null>(null);
  const [phone, setPhone] = useState<Awaited<ReturnType<typeof window.bridge.getPhoneLinkInfo>> | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    try {
      const [remote, link] = await Promise.all([
        window.bridge.getRemoteState(),
        window.bridge.getPhoneLinkInfo().catch(() => null),
      ]);
      setState(remote);
      if (link) setPhone(link);
    } catch (error) {
      setState({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  };

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 1500);
    return () => window.clearInterval(timer);
  }, []);

  const run = async (action: () => Promise<{ ok: boolean; error?: string }>, done: string) => {
    setBusy(true);
    setNote("");
    try {
      const result = await action();
      setNote(result.ok ? done : result.error || "Action failed.");
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const requests = state?.requests ?? [];
  const devices = state?.devices ?? [];
  const blocks = state?.blocks ?? [];

  return (
    <div className="mt-4 grid gap-4 text-sm">
      <p className="text-xs text-muted">
        Remote controls who can open Letta on your phone through the private Tailscale link. Approving a phone here
        shows it the 6-digit code to type on the phone. Revoking a device disconnects it immediately.
      </p>
      <section className="grid gap-2 rounded-xl border border-border p-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-ink-900">Phone link</span>
          <PhoneLinkButton />
        </div>
        <p className="text-xs text-muted">
          {phone ? phone.detail : "Checking Tailscale and portal status..."}
        </p>
        {phone?.phoneUrl && phone.serveConfigured ? (
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded-md border border-border bg-surface-secondary px-2 py-1 font-mono text-[11px]">
              {phone.phoneUrl}
            </code>
            <button type="button" className="button-secondary shrink-0" onClick={() => void copyText(phone.phoneUrl || "")}>
              Copy link
            </button>
          </div>
        ) : null}
        {!state?.ok ? (
          <p className="text-xs text-error" role="alert">{state?.error || "The mobile portal is not reachable. Start LettaRemote or restart the preview portal."}</p>
        ) : null}
      </section>

      <section className="grid gap-2 rounded-xl border border-border p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium text-ink-900">Waiting for approval</span>
          <span className="text-[11px] text-muted">{requests.length} request{requests.length === 1 ? "" : "s"}</span>
        </div>
        {requests.length === 0 ? (
          <p className="text-xs text-muted">No phone is asking for access right now. Open the phone link and tap Request approval.</p>
        ) : requests.map((request) => (
          <div key={request.id} className="grid gap-2 rounded-lg border border-accent/40 bg-accent-subtle/40 p-2.5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="font-medium text-ink-900">{request.device}</span>
              <span className="font-mono text-[10px] text-muted">{Math.max(0, Math.round(request.secondsLeft))}s left</span>
            </div>
            {request.userAgent ? <div className="truncate text-[10px] text-muted" title={request.userAgent}>{request.userAgent}</div> : null}
            {request.decided === "approved" && request.code ? (
              <>
                <div className="font-mono text-lg tracking-[0.3em] text-accent" aria-label="Pairing code">{request.code}</div>
                <p className="text-xs text-success">
                  Approved - enter this code on the phone
                  {request.scope === "temp" ? ` (limited access: ${durationText(request.durationSeconds)})` : " (no time limit)"}.
                </p>
              </>
            ) : request.decided === "denied" ? (
              <p className="text-xs text-error">Denied.</p>
            ) : (
              <>
                <div className="rounded-md border border-border bg-surface-secondary px-2 py-1 text-center font-mono text-[11px] tracking-[0.18em] text-muted">
                  CODE HIDDEN - CHOOSE ACCESS TYPE TO REVEAL
                </div>
                <div className="grid gap-2">
                  <button type="button" className="button-primary h-8 w-full justify-center text-xs" disabled={busy}
                    onClick={() => void run(() => window.bridge.approveRemoteRequest(request.id, "full"), "Approved with full access. Enter the code on the phone.")}>
                    FULL ACCESS (NO TIME LIMIT)
                  </button>
                  <DurationDropdown
                    disabled={busy}
                    onSelect={(seconds) => void run(
                      () => window.bridge.approveRemoteRequest(request.id, "temp", seconds),
                      "Approved with limited access. Enter the code on the phone.",
                    )}
                  />
                  <div className="flex justify-end">
                    <button type="button" className="button-secondary h-7 px-3 text-xs text-error" disabled={busy}
                      onClick={() => void run(() => window.bridge.denyRemoteRequest(request.id), "Request denied.")}>
                      Deny
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        ))}
      </section>

      <section className="grid gap-2 rounded-xl border border-border p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium text-ink-900">Paired devices</span>
          <span className="text-[11px] text-muted">{devices.length} device{devices.length === 1 ? "" : "s"}</span>
        </div>
        {devices.length === 0 ? (
          <p className="text-xs text-muted">No devices have access yet.</p>
        ) : devices.map((device) => (
          <div key={device.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-2">
            <div className="min-w-0 flex-1">
              <div className="font-medium text-ink-900">{device.local ? "This instance" : device.name}</div>
              <div className="text-[10px] text-muted">
                {device.scope === "temp" ? "1 hour access" : "Full access"} - paired {device.createdLabel || new Date(device.createdAt * 1000).toLocaleString()}
                {device.secondsLeft !== null ? ` - ${Math.max(0, Math.round(device.secondsLeft / 60))}m left` : " - until revoked"}
              </div>
            </div>
            <button type="button" className="button-secondary h-7 px-2.5 text-xs text-error" disabled={busy}
              onClick={() => void run(() => window.bridge.revokeRemoteDevice(device.id), "Device access revoked.")}>
              Revoke
            </button>
          </div>
        ))}
      </section>
      <section className="grid gap-2 rounded-xl border border-warning/40 p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium text-ink-900">Security blocks</span>
          <span className="text-[11px] text-muted">{blocks.length} blocked</span>
        </div>
        {blocks.length === 0 ? (
          <p className="text-xs text-muted">No connections are blocked. Three failed pairing codes within 3 seconds automatically blocks that device IP.</p>
        ) : blocks.map((block) => (
          <div key={block.ip} className={`grid gap-1.5 rounded-lg border border-warning/50 p-2.5 ${block.archived ? "opacity-60" : ""}`}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="font-medium text-ink-900">{block.device} ? {block.ip}</span>
              <span className="font-mono text-[10px] text-warning">{block.archived ? "ARCHIVED" : "BLOCKED"}</span>
            </div>
            {block.userAgent ? <div className="truncate text-[10px] text-muted" title={block.userAgent}>{block.userAgent}</div> : null}
            <div className="text-xs text-error">{block.reason}</div>
            <div className="text-[10px] text-muted">{Math.round(block.age)}s ago ? {block.attempts} failed attempts</div>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="button-secondary h-7 px-2.5 text-xs" disabled={busy}
                onClick={() => void run(() => window.bridge.unblockRemoteConnection(block.ip), "Connection unblocked.")}>
                Unblock
              </button>
              {!block.archived ? (
                <button type="button" className="button-secondary h-7 px-2.5 text-xs" disabled={busy}
                  onClick={() => void run(() => window.bridge.archiveRemoteBlock(block.ip), "Security alert archived.")}>
                  Archive
                </button>
              ) : null}
            </div>
          </div>
        ))}
      </section>
      {note ? <p className="text-xs text-muted" role="status">{note}</p> : null}
    </div>
  );
}

function randomExampleId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
    const value = Math.floor(Math.random() * 16);
    return (char === "x" ? value : (value & 0x3) | 0x8).toString(16);
  });
}

function WirePanel() {
  const [agentId, setAgentId] = useState("");
  const [conversationId, setConversationId] = useState("");
  const [agentExample] = useState(() => `agent-${randomExampleId()}`);
  const [conversationExample] = useState(() => `conv-${randomExampleId()}`);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const canSave = agentId.trim().length > 0 && conversationId.trim().length > 0 && !saving;

  const saveWire = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const result = await window.bridge.saveWireSettings({
        agentId: agentId.trim(),
        conversationId: conversationId.trim(),
      });
      if (result.ok) {
        setMessage({ text: "Wire target saved. Dev Cloud messages from the local agent will go to this chat." });
      } else {
        setMessage({ text: result.error ?? "Could not save the Wire target.", error: true });
      }
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : String(error), error: true });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mt-4 grid gap-4">
      <p className="text-xs text-muted">
        THE WIRE is the mailbox between Dev Local (this PC) and Dev Cloud. Enter the cloud agent and
        chat IDs you want to deliver to. The dim IDs shown in the fields are random examples; they
        are not saved as values.
      </p>
      <Field
        label="Cloud agent ID"
        hint="The Dev Cloud agent that receives local messages (for example agent-...)."
      >
        <input
          className="field font-mono text-xs"
          value={agentId}
          onChange={(event) => setAgentId(event.target.value)}
          placeholder={agentExample}
          spellCheck={false}
        />
      </Field>
      <Field
        label="Cloud chat / conversation ID"
        hint="The specific Dev Cloud conversation where THE WIRE messages are delivered."
      >
        <input
          className="field font-mono text-xs"
          value={conversationId}
          onChange={(event) => setConversationId(event.target.value)}
          placeholder={conversationExample}
          spellCheck={false}
        />
      </Field>
      <div className="flex items-center gap-3">
        <button type="button" className="button-primary" disabled={!canSave} onClick={() => void saveWire()}>
          {saving ? "Saving..." : "Save Wire target"}
        </button>
      </div>
      {message ? (
        <p className={`text-xs ${message.error ? "text-error" : "text-success"}`}>{message.text}</p>
      ) : null}
    </div>
  );
}

const TOOLSET_TOOL_HINTS: Record<string, string> = {
  letta:
    "Write / Edit / Read / exec_command / ViewImage / Skill / Task - full local toolset with vision and structured file edits.",
  default:
    "Claude-style toolset: Write / Edit / Read / Bash / Skill / Task (no ViewImage). Letta recommends this for non-OpenAI models.",
  codex:
    "Codex toolset: ApplyPatch / exec_command / ViewImage - designed for GPT/Codex models. Local Qwen handles ApplyPatch syntax less reliably.",
  none: "No bundled harness tools; only connected custom tools.",
};

function ToolsetPanel() {
  const agentId = useAppStore((state) => state.agentId);
  const agents = useAppStore((state) => state.agents);
  const currentAgent = agents.find((agent) => agent.id === agentId);
  const [status, setStatus] = useState<AgentToolsetStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!agentId) {
      setStatus(null);
      return;
    }
    let live = true;
    setLoading(true);
    setError("");
    window.bridge
      .getAgentToolset(agentId)
      .then((next) => {
        if (!live) return;
        setStatus(next);
      })
      .catch((failure: unknown) => {
        if (live) setError(failure instanceof Error ? failure.message : String(failure));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [agentId]);

  const choose = async (preference: string) => {
    if (!agentId || busyId) return;
    setBusyId(preference);
    setError("");
    setNote("");
    try {
      const next = await window.bridge.setAgentToolset(agentId, preference);
      setStatus(next);
      setNote(`Toolset set to ${preference}. It applies when the next message starts a fresh harness session.`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusyId(null);
    }
  };

  if (!agentId) {
    return <p className="mt-4 text-xs text-muted">Select an agent to configure its toolset.</p>;
  }

  const options = status?.available ?? [];
  return (
    <div className="mt-4 grid gap-3">
      <div>
        <h2 className="text-sm font-semibold text-ink-900">Toolset</h2>
        <p className="mt-1 text-xs leading-relaxed text-muted">
          Which tools {currentAgent?.name ?? "this agent"} can call. Applies to a new harness session (the next
          message), not a turn already running.
        </p>
      </div>
      <p className="rounded-lg border border-border bg-surface-secondary px-3 py-2 text-[11px] leading-relaxed text-muted">
        <strong className="text-ink-800">For local Qwen / non-OpenAI models:</strong> use the{" "}
        <strong className="text-ink-800">Letta</strong> toolset for Write/Edit plus ViewImage, or{" "}
        <strong className="text-ink-800">Claude</strong> if you do not need image viewing. Avoid{" "}
        <strong className="text-ink-800">Codex</strong> with Qwen: it exposes ApplyPatch instead of Write/Edit and local
        models tend to make patch-syntax and Windows encoding mistakes.
      </p>
      {loading ? <p className="text-xs text-muted">Checking current toolset...</p> : null}
      {status ? (
        <>
          <p className="text-[11px] text-muted">
            Preference: <span className="font-mono text-ink-800">{status.preference}</span>
            {status.current ? (
              <>
                {" "}? active: <span className="font-mono text-ink-800">{status.current}</span>
              </>
            ) : null}
          </p>
          <div className="grid gap-2">
            {options.map((option) => {
              const active = status.preference === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  disabled={busyId !== null}
                  onClick={() => void choose(option.id)}
                  className={`rounded-xl border px-3.5 py-3 text-left transition-colors ${
                    active
                      ? "border-accent bg-accent/10"
                      : "border-border bg-surface-secondary hover:border-accent/50"
                  } disabled:opacity-60`}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-ink-900">
                      {option.id === "auto" ? "Auto" : option.display_name || option.label || option.id}
                    </span>
                    <span className="text-[10px] uppercase tracking-wide text-muted">
                      {busyId === option.id ? "saving..." : active ? "selected" : option.id}
                    </span>
                  </span>
                  <span className="mt-1 block text-[11px] leading-relaxed text-muted">
                    {option.description}
                  </span>
                  {TOOLSET_TOOL_HINTS[option.id] ? (
                    <span className="mt-1 block text-[11px] leading-relaxed text-ink-700">
                      {TOOLSET_TOOL_HINTS[option.id]}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </>
      ) : null}
      {error ? <p className="whitespace-pre-wrap text-xs text-error">{error}</p> : null}
      {note ? <p className="text-xs text-success">{note}</p> : null}
    </div>
  );
}

function DreamPanel() {
  const agentId = useAppStore((state) => state.agentId);
  const activeId = useAppStore((state) => state.activeId);
  const conversations = useAppStore((state) => state.conversations);
  const subagents = useAppStore((state) => state.subagents);
  const refreshSubagents = useAppStore((state) => state.refreshSubagents);
  const selectAgent = useAppStore((state) => state.selectAgent);
  const setSettingsOpen = useAppStore((state) => state.setSettingsOpen);
  const conversationId = activeId ?? conversations[0]?.id ?? "default";
  const [current, setCurrent] = useState<{
    trigger: "off" | "step-count" | "compaction-event";
    step_count: number;
    merge: "auto" | "explicit";
    merge_instructions: string;
    agent_id?: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [dreamStatus, setDreamStatus] = useState<DreamStatus | null>(null);
  const [runningDream, setRunningDream] = useState(false);
  const [runMessage, setRunMessage] = useState("");

  useEffect(() => {
    if (!agentId) return;
    let live = true;
    const poll = () => {
      void refreshSubagents(agentId);
      window.bridge
        .getDreamStatus(agentId, conversationId)
        .then((status) => {
          if (live) setDreamStatus(status);
        })
        .catch(() => undefined);
    };
    poll();
    const timer = window.setInterval(poll, 2500);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [agentId, conversationId, refreshSubagents]);

  useEffect(() => {
    if (!agentId) {
      setLoading(false);
      return;
    }
    let live = true;
    setLoading(true);
    setError(null);
    Promise.resolve(window.bridge.getReflectionSettings(agentId, conversationId))
      .then((snapshot) => {
        if (!live) return;
        setCurrent(
          snapshot
            ? {
                agent_id: snapshot.agent_id,
                trigger: snapshot.trigger,
                step_count: snapshot.step_count,
                merge: snapshot.merge,
                merge_instructions: snapshot.merge_instructions,
              }
            : { trigger: "step-count", step_count: 30, merge: "auto", merge_instructions: "" },
        );
      })
      .catch((failure: unknown) => {
        if (!live) return;
        setError(failure instanceof Error ? failure.message : String(failure));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [agentId, conversationId]);

  const runDreamNow = async () => {
    if (!agentId || runningDream) return;
    setRunningDream(true);
    setRunMessage("");
    setError(null);
    try {
      const result = await useAppStore.getState().requestDream(agentId, conversationId);
      if (result.ok) {
        setRunMessage(
          result.queued
            ? "A turn is running. Dream will start automatically after it ends."
            : result.output ?? "Started a reflection pass for this conversation.",
        );
        void refreshSubagents(agentId);
      } else {
        setError(result.error ?? "Could not start Dream.");
      }
      const status = await window.bridge.getDreamStatus(agentId, conversationId).catch(() => null);
      if (status) setDreamStatus(status);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setRunningDream(false);
    }
  };

  const saveDream = async () => {
    if (!agentId || !current) return;
    setSaving(true);
    setNote("");
    setError(null);
    try {
      const result = await window.bridge.setReflectionSettings(agentId, conversationId, {
        trigger: current.trigger,
        step_count: Math.max(1, Math.round(current.step_count || 30)),
        merge: current.merge,
        merge_instructions: current.merge_instructions,
      });
      if (result.ok) {
        setNote("Dream settings saved.");
      } else {
        setError(result.error ?? "Could not save Dream settings.");
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSaving(false);
    }
  };

  const previewDream = useDesignPreview((state) => state.dream);

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-xs text-muted">
        <Spinner className="h-3.5 w-3.5" /> Loading Dream settings...
      </div>
    );
  }
  if (!agentId || !current) {
    return <p className="text-xs text-muted">Select an agent to configure Dream.</p>;
  }
  const reflectionAgents = subagents
    .filter((agent) => agent.subagentType === "reflection")
    .sort((a, b) => (b.subagentUpdatedAt ?? 0) - (a.subagentUpdatedAt ?? 0));
  const activeReflection = reflectionAgents.find((agent) => agent.subagentStatus === "running");
  // The transcript state's started/succeeded timestamps are authoritative; the
  // sub-agent dot stays "running" for 90s after the last write, which made a
  // finished Dream look active again.
  const dreamingNow = previewDream || (dreamStatus ? dreamStatus.running : Boolean(activeReflection));
  return (
    <div className="mt-4 grid w-full gap-4 text-sm md:grid-cols-2">
      <div className="md:col-span-2">
        <h2 className="text-sm font-semibold text-ink-900">Dream settings</h2>
        <p className="mt-1 text-xs text-muted">
          Dream is Letta's reflection pass over memory. Choose when it runs and whether its memory changes are
          applied automatically or reviewed by the agent first.
        </p>
      </div>
      <div className="rounded-xl border border-border bg-surface-secondary p-3 md:col-span-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-muted">Dream status</span>
        </div>
        {dreamStatus ? (
          <div className="mt-2 grid gap-1 text-[11px] text-ink-700">
            <div>
              Steps since last Dream: <strong className="tabular-nums">{dreamStatus.stepsSinceLastReflection}</strong>
              {current.trigger === "step-count" ? (
                <span className="text-muted"> / {current.step_count}</span>
              ) : null}
            </div>
            <div>
              Completed steps: <span className="tabular-nums">{dreamStatus.totalCompletedSteps}</span> - reflected
              through: <span className="tabular-nums">{dreamStatus.reflectedCompletedSteps}</span>
            </div>
            <div>
              Last Dream:{" "}
              {dreamStatus.lastReflectionSucceededAt
                ? new Date(dreamStatus.lastReflectionSucceededAt).toLocaleString()
                : "Never"}
            </div>
            {dreamStatus.running && dreamStatus.lastReflectionStartedAt ? (
              <div className="text-accent">
                Started: {new Date(dreamStatus.lastReflectionStartedAt).toLocaleString()}
              </div>
            ) : null}
            {!dreamStatus.exists ? (
              <div className="text-muted">No reflection transcript yet for this chat - send a message first.</div>
            ) : null}
          </div>
        ) : (
          <p className="mt-2 text-[11px] text-muted">Checking reflection state...</p>
        )}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={`button-secondary h-7 px-2.5 text-xs ${dreamingNow ? "text-accent" : ""}`}
            style={dreamingNow ? { color: "var(--color-accent)" } : undefined}
            disabled={runningDream || dreamingNow || !agentId}
            onClick={() => void runDreamNow()}
          >
            {runningDream || dreamingNow ? (
              <Spinner className={`h-3 w-3 ${dreamingNow ? "text-accent" : ""}`} />
            ) : null}
            {dreamingNow ? "Dreaming..." : runningDream ? "Starting..." : "Run Dream now"}
          </button>
          <span className="text-[10px] leading-snug text-muted">
            Runs in the background on the current model; it queues behind active chat turns.
          </span>
        </div>
        {runMessage ? <p className="mt-2 text-xs text-success">{runMessage}</p> : null}
        <div className="mt-3 border-t border-border pt-2">
          <div className="text-[10px] font-semibold uppercase tracking-wide text-muted">
            Dream transcripts
          </div>
          {reflectionAgents.length === 0 ? (
            <p className="mt-1 text-[10px] text-muted">
              No reflection run recorded yet. Run Dream now or /dream in chat, then open its transcript here or under
              Sub-Agents.
            </p>
          ) : (
            <div className="mt-1 grid gap-0.5">
              {reflectionAgents.slice(0, 4).map((agent) => (
                <button
                  key={agent.id}
                  type="button"
                  onClick={() => {
                    setSettingsOpen(false);
                    void selectAgent(agent.id, { persist: false });
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-[11px] text-ink-800 hover:bg-surface-tertiary"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        agent.subagentStatus === "running"
                          ? "animate-pulse bg-success"
                          : agent.subagentStatus === "error"
                            ? "bg-error"
                            : "bg-muted-light"
                      }`}
                    />
                    <span className="truncate">{agent.name}</span>
                    <span className="text-muted">
                      {agent.subagentStatus === "running" ? "running" : "finished"}
                    </span>
                  </span>
                  <span className="shrink-0 text-accent">Open transcript</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      <div className="grid content-start gap-2">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-muted">Run Dream</div>
        <div className="grid gap-1.5 rounded-xl border border-border bg-surface-secondary p-3">
          {[
            { value: "off" as const, label: "Off", detail: "Never run Dream automatically." },
            { value: "compaction-event" as const, label: "On compaction", detail: "Run Dream after the context is compacted." },
            { value: "step-count" as const, label: "Every N steps", detail: "Run periodically after a number of steps." },
          ].map((option) => (
            <label
              key={option.value}
              className={`flex cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-2 transition-colors ${
                current.trigger === option.value
                  ? "border-accent/60 bg-accent/5"
                  : "border-transparent hover:bg-surface-tertiary"
              }`}
            >
              <input
                type="radio"
                name="dream-trigger"
                className="mt-1 accent-[var(--color-accent)]"
                checked={current.trigger === option.value}
                onChange={() => setCurrent({ ...current, trigger: option.value })}
              />
              <span className="min-w-0 flex-1">
                <span className="block text-sm text-ink-800">{option.label}</span>
                <span className="block text-[11px] text-muted">{option.detail}</span>
              </span>
              {option.value === "step-count" ? (
                <input
                  type="number"
                  min={1}
                  disabled={current.trigger !== "step-count"}
                  value={current.step_count}
                  onChange={(event) =>
                    setCurrent({ ...current, step_count: Math.max(1, Number(event.target.value) || 1) })
                  }
                  className="field h-7 w-20 py-0 text-right font-mono text-xs disabled:cursor-not-allowed disabled:opacity-40"
                  aria-label="Steps between Dream runs"
                />
              ) : null}
            </label>
          ))}
        </div>
      </div>
      <div className="grid content-start gap-2">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-muted">Memory updates</div>
        <div className="grid gap-1.5 rounded-xl border border-border bg-surface-secondary p-3">
          {[
            { value: "auto" as const, label: "Apply automatically", detail: "Dream writes its memory updates directly." },
            { value: "explicit" as const, label: "Agent reviews before applying", detail: "Dream returns proposals for the agent to review." },
          ].map((option) => (
            <label
              key={option.value}
              className={`flex cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-2 transition-colors ${
                current.merge === option.value
                  ? "border-accent/60 bg-accent/5"
                  : "border-transparent hover:bg-surface-tertiary"
              }`}
            >
              <input
                type="radio"
                name="dream-merge"
                className="mt-1 accent-[var(--color-accent)]"
                checked={current.merge === option.value}
                onChange={() => setCurrent({ ...current, merge: option.value })}
              />
              <span className="min-w-0 flex-1">
                <span className="block text-sm text-ink-800">{option.label}</span>
                <span className="block text-[11px] text-muted">{option.detail}</span>
              </span>
            </label>
          ))}
        </div>
      </div>
      <label className="grid gap-1 md:col-span-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-muted">Review instructions</span>
        <textarea
          value={current.merge_instructions}
          onChange={(event) => setCurrent({ ...current, merge_instructions: event.target.value })}
          rows={4}
          placeholder="Additional instructions for reviewing memory updates"
          className="field resize-y font-mono text-xs"
        />
      </label>
      {error ? <p className="text-xs text-error md:col-span-2" role="alert">{error}</p> : null}
      {note ? <p className="text-xs text-success md:col-span-2">{note}</p> : null}
      <div className="flex items-center gap-2 md:col-span-2">
        <button type="button" className="button-primary" disabled={saving} onClick={() => void saveDream()}>
          {saving ? <Spinner className="h-3.5 w-3.5" /> : null}
          Save Dream settings
        </button>
      </div>
    </div>
  );
}

export function SettingsDialog() {
  const open = useAppStore((state) => state.settingsOpen);
  const tab = useAppStore((state) => state.settingsTab);
  const settings = useAppStore((state) => state.settings);
  const saveSettings = useAppStore((state) => state.saveSettings);
  const setSettingsOpen = useAppStore((state) => state.setSettingsOpen);
  const openSettings = useAppStore((state) => state.openSettings);

  return (
    <Dialog.Root open={open} onOpenChange={setSettingsOpen} modal={false}>
      <Dialog.Portal>
        <div
          aria-hidden="true"
          className="fixed inset-0 z-[80] bg-black/40"
          style={{ backdropFilter: "blur(17px) saturate(120%)", WebkitBackdropFilter: "blur(17px) saturate(120%)" }}
          onClick={() => {
            if (document.documentElement.dataset.tourActive !== "1") setSettingsOpen(false);
          }}
        />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed left-1/2 top-1/2 z-[85] flex max-h-[calc(100%-2rem)] w-[calc(100%-2rem)] max-w-5xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-elevated focus:outline-none"
          // Clicking outside closes it exactly like the close button, except during the guided tour.
          onPointerDownOutside={(event) => {
            if (document.documentElement.dataset.tourActive === "1") {
              event.preventDefault();
              return;
            }
            setSettingsOpen(false);
          }}
          onInteractOutside={(event) => {
            // During the guided tour, focus moving to the tour's Next button must
            // not dismiss Settings before the click advances the step.
            if (document.documentElement.dataset.tourActive === "1") event.preventDefault();
          }}
          onFocusOutside={(event) => {
            if (document.documentElement.dataset.tourActive === "1") event.preventDefault();
          }}
          onEscapeKeyDown={(event) => {
            if (document.documentElement.dataset.tourActive === "1") event.preventDefault();
          }}
        >
          <div className="shrink-0 px-5 pt-4">
          <div className="flex items-center justify-between">
            <Dialog.Title className="text-base font-semibold text-ink-900">Settings</Dialog.Title>
            <Dialog.Close
              aria-label="Close"
              className="rounded-lg p-1.5 text-muted hover:bg-surface-tertiary hover:text-ink-800"
            >
              <CloseIcon className="h-4 w-4" />
            </Dialog.Close>
          </div>
          <div role="tablist" className="mt-3 flex flex-nowrap gap-1 overflow-x-auto border-b border-border [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                data-tour={`settings-tab-${item.id}`}
                aria-selected={tab === item.id}
                onClick={() => openSettings(item.id)}
                className={`-mb-px shrink-0 whitespace-nowrap border-b-2 px-2.5 py-2 text-sm transition-colors ${tab === item.id ? "border-accent font-medium text-ink-900" : "border-transparent text-muted hover:text-ink-800"}`}
              >
                {item.label}
              </button>
            ))}
          </div>
          </div>
          <div key={tab} className="ui-list-fade min-h-0 flex-1 overflow-y-auto px-5 pb-5">
          {/* Mounted per open so the form always starts from the saved settings. */}
          {open && tab === "connection" && settings && (
            <SettingsForm settings={settings} onClose={() => setSettingsOpen(false)} />
          )}
          {open && tab === "features" && (
            <div className="mt-4 grid gap-3">
              <p className="text-sm text-muted">
                A map of what this app can do. Start the guided feature tour any time; it walks through the main
                workspace step by step.
              </p>
              <div>
                <button
                  type="button"
                  className="button-primary"
                  onClick={() => {
                    setSettingsOpen(false);
                    window.dispatchEvent(new Event("oss-ui-onboarding"));
                  }}
                >
                  Show features (start tour)
                </button>
              </div>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {FEATURE_MAP.map(([name, text]) => (
                  <div key={name} className="rounded-xl border border-border bg-surface-secondary p-3">
                    <div className="text-xs font-semibold text-ink-900">{name}</div>
                    <p className="mt-1 text-[11px] leading-relaxed text-muted">{text}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
          {open && tab === "providers" && <ProvidersPanel />}
          {open && tab === "presets" && settings && (
            <PresetsPanel presets={settings.presets} onSave={(presets) => saveSettings({ presets })} />
          )}
          {open && tab === "permissions" && settings && (
            <PermissionsPanel policies={settings.toolPolicies} />
          )}
          {open && tab === "developer" && <DeveloperPanel />}
          {open && tab === "voice" && <VoicePanel />}
          {open && tab === "wire" && <WirePanel />}
          {open && tab === "remote" && <RemotePanel />}
          {open && tab === "usage" && settings && (
            <UsagePanel
              budget={settings.monthlyBudgetUsd ?? 100}
              onBudget={(monthlyBudgetUsd) => void saveSettings({ monthlyBudgetUsd })}
            />
          )}
          {open && tab === "toolset" && <ToolsetPanel />}
          {open && tab === "dream" && <DreamPanel />}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
