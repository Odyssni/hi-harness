import { Checkbox } from '@heroui/react/checkbox';
import { Input } from '@heroui/react/input';
import { Label } from '@heroui/react/label';
import type {
  GptImportCredential,
  RuntimeModelConfiguration,
  RuntimeModelProtocol,
} from '@hi-harness/contracts';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { client } from '../../host/chat-client.js';
import { t } from '../../i18n/locale.js';
import { LoadingLabel } from '../../ui/loading.js';
import { FeedbackToast } from '../../ui/result-toast.js';
import { UiSelect } from '../../ui/ui-select.js';

export const openAiBaseUrl = 'https://api.openai.com/v1';

export interface CustomModelPreset {
  readonly name: string;
  readonly url: string;
  readonly protocol: RuntimeModelProtocol;
}

const allPresets: readonly CustomModelPreset[] = [
  { name: 'OpenAI', url: openAiBaseUrl, protocol: 'responses' },
  { name: 'xAI', url: 'https://api.x.ai/v1', protocol: 'responses' },
  { name: 'DeepSeek', url: 'https://api.deepseek.com/v1', protocol: 'chat-completions' },
  { name: 'SiliconFlow', url: 'https://api.siliconflow.cn/v1', protocol: 'chat-completions' },
];

export function presetsForProtocols(
  protocols: readonly RuntimeModelProtocol[],
): CustomModelPreset[] {
  return allPresets.filter((preset) => protocols.includes(preset.protocol));
}

export function modelConfigurationError(error: unknown): string {
  const code = error instanceof Error ? error.message : '';
  return code === 'conflict'
    ? t('settings.modelSettings.theConfigurationChangedOrThe')
    : code === 'unauthenticated'
      ? t('settings.modelSettings.signInAgainToConfigure')
      : code === 'forbidden'
        ? t('settings.modelSettings.thisAccountLacksAccessTo')
        : code === 'invalid_request'
          ? t('settings.modelSettings.checkTheModelNameProtocol')
          : t('settings.modelSettings.theActionIsUnconfirmedReopen');
}

export function modelDiscoveryError(error: unknown): string {
  const code = error instanceof Error ? error.message : '';
  return ['forbidden', 'invalid_request', 'not_found'].includes(code)
    ? t('settings.modelSettings.gptKeyRejected')
    : t('settings.modelSettings.gptDiscoveryFailed');
}

/** Blank leaves the provider default; invalid input returns undefined. */
export function parseMaxOutputTokens(raw: string): number | null | undefined {
  const value = raw.trim();
  if (!value) return null;
  if (!/^\d+$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : undefined;
}

export function MaxOutputTokensField({
  protocol,
  value,
  disabled,
  onChange,
}: {
  protocol: RuntimeModelProtocol;
  value: string;
  disabled?: boolean;
  onChange(value: string): void;
}) {
  const supported = protocol === 'responses';
  return (
    <label className="settings-form-field">
      {t('settings.modelSettings.maxOutputTokens')}
      <Input
        variant="secondary"
        aria-label={t('settings.modelSettings.maxOutputTokens')}
        type="number"
        inputMode="numeric"
        min={1}
        step={1}
        value={supported ? value : ''}
        placeholder={t('settings.modelSettings.maxOutputTokensPlaceholder')}
        disabled={Boolean(disabled) || !supported}
        onChange={(event) => onChange(event.target.value)}
      />
      <small className="settings-form-description">
        {t(
          supported
            ? 'settings.modelSettings.maxOutputTokensHelp'
            : 'settings.modelSettings.maxOutputTokensUnsupported',
        )}
      </small>
    </label>
  );
}

export interface CustomModelFormControl {
  submitLabel: string;
  submitDisabled: boolean;
  busy: boolean;
  onSubmit(): Promise<void>;
  content: ReactNode;
}

export function useCustomModelForm({
  active,
  resetKey,
  value,
  items,
  protocols,
  onSaved,
  onImported,
}: {
  active: boolean;
  resetKey: string;
  value: RuntimeModelConfiguration | null;
  items: readonly RuntimeModelConfiguration[];
  protocols: readonly RuntimeModelProtocol[];
  onSaved(): Promise<void>;
  onImported(count: number): Promise<void>;
}): CustomModelFormControl {
  const presets = presetsForProtocols(protocols);
  const defaultProvider = presets[0]?.url ?? 'custom';
  const defaultProtocol = presets[0]?.protocol ?? protocols[0]!;

  const [draftId, setDraftId] = useState(() => value?.id ?? crypto.randomUUID());
  const [provider, setProvider] = useState(defaultProvider);
  const [baseUrl, setBaseUrl] = useState(value?.baseUrl ?? '');
  const [protocol, setProtocol] = useState<RuntimeModelProtocol>(
    value?.protocol ?? defaultProtocol,
  );
  const [name, setName] = useState(value?.name ?? '');
  const [nameEdited, setNameEdited] = useState(Boolean(value));
  const [model, setModel] = useState(value?.model ?? '');
  const [maxOutputTokens, setMaxOutputTokens] = useState(
    value?.maxOutputTokens === undefined ? '' : String(value.maxOutputTokens),
  );
  const [rawKey, setRawKey] = useState<string | undefined>(value ? '' : undefined);
  const [editingKey, setEditingKey] = useState(false);
  const [manualEntry, setManualEntry] = useState(false);
  const [discoveredIds, setDiscoveredIds] = useState<string[]>();
  const [selectedModels, setSelectedModels] = useState<string[]>([]);
  const [discovering, setDiscovering] = useState(false);
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState('');
  const discoveryVersion = useRef(0);

  useEffect(() => {
    discoveryVersion.current++;
    const nextPresets = presetsForProtocols(protocols);
    setDraftId(value?.id ?? crypto.randomUUID());
    setProvider(nextPresets[0]?.url ?? 'custom');
    setBaseUrl(value?.baseUrl ?? '');
    setProtocol(value?.protocol ?? nextPresets[0]?.protocol ?? protocols[0]!);
    setName(value?.name ?? '');
    setNameEdited(Boolean(value));
    setModel(value?.model ?? '');
    setMaxOutputTokens(value?.maxOutputTokens === undefined ? '' : String(value.maxOutputTokens));
    setRawKey(value ? '' : undefined);
    setEditingKey(false);
    setManualEntry(false);
    setDiscoveredIds(undefined);
    setSelectedModels([]);
    setDiscovering(false);
    setSaving(false);
    setAttempt(0);
    setError('');
  }, [resetKey]);

  useEffect(() => {
    if (!active) {
      discoveryVersion.current++;
      setDiscovering(false);
    }
  }, [active]);

  const isEditing = value !== null;
  const isOpenAi = !isEditing && provider === openAiBaseUrl;
  const isCustom = !isEditing && provider === 'custom';
  const openAiItems = items.filter((item) => item.baseUrl?.replace(/\/+$/, '') === openAiBaseUrl);
  const savedOpenAiId = openAiItems.find((item) => item.hasApiKey)?.id;
  const usingSavedKey = isOpenAi && rawKey === undefined && Boolean(savedOpenAiId);
  const keyText = rawKey ?? '';
  const resolvedUrl = isEditing ? baseUrl.trim() : isCustom ? baseUrl.trim() : provider;
  const limitSupported = protocol === 'responses';
  const limitInvalid = limitSupported && parseMaxOutputTokens(maxOutputTokens) === undefined;
  // Only an active write blocks closing or switching providers; discovery stays non-blocking.
  const busy = saving;

  useEffect(() => {
    if (!active || isEditing || !usingSavedKey || !savedOpenAiId) return;
    const version = ++discoveryVersion.current;
    setDiscovering(true);
    setDiscoveredIds(undefined);
    setSelectedModels([]);
    setError('');
    void client
      .discoverGptModels({ configurationId: savedOpenAiId })
      .then((ids) => {
        if (version !== discoveryVersion.current) return;
        setDiscoveredIds(ids);
      })
      .catch((err) => {
        if (version !== discoveryVersion.current) return;
        setError(modelDiscoveryError(err));
      })
      .finally(() => {
        if (version === discoveryVersion.current) setDiscovering(false);
      });
    return () => {
      if (version === discoveryVersion.current) {
        discoveryVersion.current++;
        setDiscovering(false);
      }
    };
  }, [active, isEditing, usingSavedKey, savedOpenAiId, attempt]);

  function clearCatalog() {
    discoveryVersion.current++;
    setDiscovering(false);
    setDiscoveredIds(undefined);
    setSelectedModels([]);
    setModel('');
    if (!nameEdited) setName('');
    setError('');
  }

  async function saveSingleConfiguration(targetModel: string, targetProtocol = protocol) {
    const trimmedModel = targetModel.trim();
    const displayName = (name.trim() || trimmedModel).trim();
    const supportsLimit = targetProtocol === 'responses';
    await client.saveModelConfiguration({
      id: draftId,
      expectedRevision: value?.revision ?? null,
      name: displayName,
      model: trimmedModel,
      protocol: targetProtocol,
      baseUrl: resolvedUrl,
      maxOutputTokens: supportsLimit ? (parseMaxOutputTokens(maxOutputTokens) ?? null) : null,
      ...(isEditing
        ? editingKey
          ? { apiKey: keyText.trim() || null }
          : {}
        : keyText.trim()
          ? { apiKey: keyText.trim() }
          : {}),
    });
    await onSaved();
  }

  async function discoverCatalog() {
    if (saving || discovering || !resolvedUrl || (!usingSavedKey && !keyText.trim())) return;
    const version = ++discoveryVersion.current;
    setDiscovering(true);
    setError('');
    try {
      const catalog = await client.discoverGptModels(
        usingSavedKey
          ? { configurationId: savedOpenAiId! }
          : isOpenAi
            ? { apiKey: keyText.trim() }
            : { baseUrl: resolvedUrl, apiKey: keyText.trim() },
      );
      if (version !== discoveryVersion.current) return;
      if (isOpenAi) {
        setDiscoveredIds(catalog);
        const unadded = catalog.filter((id) => !openAiItems.some((item) => item.model === id));
        if (unadded.length === 1) {
          setSelectedModels([unadded[0]!]);
          if (!nameEdited) setName(unadded[0]!);
        } else {
          setSelectedModels([]);
        }
      } else if (catalog.length > 0) {
        setDiscoveredIds(catalog);
        if (catalog.length === 1) {
          setModel(catalog[0]!);
          if (!nameEdited) setName(catalog[0]!);
        } else {
          setModel('');
        }
      } else {
        setError(t('settings.modelSettings.noAvailableModels'));
      }
    } catch (err) {
      if (version === discoveryVersion.current) setError(modelDiscoveryError(err));
    } finally {
      if (version === discoveryVersion.current) setDiscovering(false);
    }
  }

  if (isEditing) {
    return {
      submitLabel: t(saving ? 'settings.modelSettings.saving' : 'settings.modelSettings.saveModel'),
      submitDisabled: !name.trim() || !model.trim() || !resolvedUrl || limitInvalid,
      busy,
      async onSubmit() {
        if (busy) return;
        setSaving(true);
        setError('');
        try {
          await saveSingleConfiguration(model, protocol);
        } catch (err) {
          setError(modelConfigurationError(err));
        } finally {
          setSaving(false);
        }
      },
      content: (
        <>
          <label className="settings-form-field">
            {t('settings.modelSettings.displayName')}
            <Input
              variant="secondary"
              aria-label={t('settings.modelSettings.modelDisplayName')}
              value={name}
              required
              maxLength={256}
              disabled={busy}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          {protocols.length > 1 && (
            <UiSelect
              label={t('settings.modelSettings.protocol')}
              accessibleLabel={t('settings.modelSettings.modelProtocol')}
              value={protocol}
              disabled={busy}
              onChange={(next) => setProtocol(next as RuntimeModelProtocol)}
              options={protocols.map((item) => ({
                value: item,
                label: item === 'responses' ? 'Responses' : 'Chat Completions',
              }))}
            />
          )}
          <label className="settings-form-field">
            {t('settings.modelSettings.serviceUrl')}
            <Input
              variant="secondary"
              aria-label={t('settings.modelSettings.modelServiceUrl')}
              value={baseUrl}
              type="url"
              placeholder="https://api.example.com/v1"
              required
              disabled={busy}
              onChange={(event) => setBaseUrl(event.target.value)}
            />
          </label>
          <label className="settings-form-field">
            {t('settings.modelSettings.modelId')}
            <Input
              variant="secondary"
              aria-label={t('settings.modelSettings.modelId')}
              value={model}
              required
              maxLength={256}
              placeholder={t('settings.modelSettings.modelIdFromTheProvider')}
              disabled={busy}
              onChange={(event) => setModel(event.target.value)}
            />
          </label>
          <label className="settings-form-field">
            {t('settings.decisionSettings.apiKey')}
            <Input
              variant="secondary"
              aria-label={t('settings.modelSettings.modelApiKey')}
              type="password"
              autoComplete="new-password"
              value={value.hasApiKey && !editingKey ? '••••••••••••' : keyText}
              disabled={busy}
              placeholder={t('settings.decisionSettings.apiKey')}
              onFocus={(event) => {
                if (value.hasApiKey && !editingKey) event.target.select();
              }}
              onChange={(event) => {
                setRawKey(
                  !editingKey ? event.target.value.replaceAll('•', '') : event.target.value,
                );
                setEditingKey(true);
              }}
            />
          </label>
          <MaxOutputTokensField
            protocol={protocol}
            value={maxOutputTokens}
            disabled={busy}
            onChange={setMaxOutputTokens}
          />
          {error && <FeedbackToast tone="danger">{error}</FeedbackToast>}
        </>
      ),
    };
  }

  const useManualFields = isCustom && manualEntry;
  const effectiveModel = useManualFields ? model : discoveredIds?.includes(model) ? model : '';
  const needsCatalogDiscovery = !useManualFields && discoveredIds === undefined;
  const isBatchOpenAiImport =
    isOpenAi && discoveredIds !== undefined && (usingSavedKey || selectedModels.length > 1);

  const submitLabel = saving
    ? t('settings.modelSettings.saving')
    : needsCatalogDiscovery
      ? discovering
        ? t('settings.modelSettings.loadingGpt')
        : t('settings.modelSettings.verifyKeyAndGetModels')
      : isBatchOpenAiImport
        ? t('settings.modelSettings.gptImportSelected', { count: selectedModels.length })
        : t('settings.modelSettings.saveModel');

  const submitDisabled =
    discovering ||
    (needsCatalogDiscovery
      ? !resolvedUrl || (!usingSavedKey && !keyText.trim())
      : isBatchOpenAiImport
        ? selectedModels.length === 0
        : isOpenAi
          ? selectedModels.length !== 1 ||
            !(name.trim() || selectedModels[0]!.trim()) ||
            limitInvalid
          : !resolvedUrl ||
            !effectiveModel.trim() ||
            !(name.trim() || effectiveModel.trim()) ||
            (!useManualFields && !keyText.trim()) ||
            limitInvalid);

  async function submitAdd() {
    if (busy || discovering) return;
    if (needsCatalogDiscovery) {
      await discoverCatalog();
      return;
    }
    setSaving(true);
    setError('');
    try {
      if (isBatchOpenAiImport) {
        const credential: GptImportCredential = usingSavedKey
          ? { configurationId: savedOpenAiId! }
          : { apiKey: keyText.trim() };
        const result = await client.importGptModels(credential, selectedModels);
        await onImported(result.added);
        return;
      }
      if (isOpenAi) {
        await saveSingleConfiguration(selectedModels[0]!, 'responses');
        return;
      }
      await saveSingleConfiguration(effectiveModel, protocol);
    } catch (err) {
      setError(
        isBatchOpenAiImport
          ? t('settings.modelSettings.gptImportFailed')
          : modelConfigurationError(err),
      );
    } finally {
      setSaving(false);
    }
  }

  return {
    submitLabel,
    submitDisabled,
    busy,
    onSubmit: submitAdd,
    content: (
      <>
        <UiSelect
          label={t('settings.modelSettings.provider')}
          value={provider}
          disabled={busy}
          options={[
            ...presets.map((preset) => ({ label: preset.name, value: preset.url })),
            { label: t('settings.modelSettings.customCompatibleService'), value: 'custom' },
          ]}
          onChange={(next) => {
            clearCatalog();
            setProvider(next);
            setBaseUrl(next === 'custom' ? '' : next);
            setRawKey(next === openAiBaseUrl ? undefined : '');
            setEditingKey(false);
            setManualEntry(false);
            setName('');
            setNameEdited(false);
            setProtocol(presets.find((preset) => preset.url === next)?.protocol ?? protocols[0]!);
          }}
        />
        {isCustom && (
          <>
            <label className="settings-form-field">
              {t('settings.modelSettings.serviceUrl')}
              <Input
                variant="secondary"
                aria-label={t('settings.modelSettings.modelServiceUrl')}
                type="url"
                placeholder="https://api.example.com/v1"
                required
                disabled={busy}
                value={baseUrl}
                onChange={(event) => {
                  setBaseUrl(event.target.value);
                  if (!manualEntry) clearCatalog();
                  else setError('');
                }}
              />
            </label>
            {protocols.length > 1 && (
              <UiSelect
                label={t('settings.modelSettings.protocol')}
                accessibleLabel={t('settings.modelSettings.modelProtocol')}
                value={protocol}
                options={protocols.map((item) => ({
                  label: item === 'responses' ? 'Responses' : 'Chat Completions',
                  value: item,
                }))}
                disabled={busy}
                onChange={(next) => setProtocol(next as RuntimeModelProtocol)}
              />
            )}
            <div>
              <button
                type="button"
                className="pill"
                disabled={busy}
                onClick={() => {
                  setManualEntry(!manualEntry);
                  clearCatalog();
                }}
              >
                {t(
                  manualEntry
                    ? 'settings.modelSettings.loadModelsFromService'
                    : 'settings.modelSettings.enterModelManually',
                )}
              </button>
            </div>
          </>
        )}
        {!useManualFields && resolvedUrl && (
          <p className="gpt-import-endpoint">
            <span>{t('settings.modelSettings.gptRequestUrl')}</span>
            <code dir="ltr">{resolvedUrl.replace(/\/+$/, '')}/models</code>
          </p>
        )}
        <label className="settings-form-field">
          <span className="settings-key-heading">
            {t('settings.decisionSettings.apiKey')}{' '}
            {isOpenAi && (
              <a
                className="settings-key-link"
                href="https://platform.openai.com/api-keys"
                target="_blank"
                rel="noreferrer"
              >
                {t('setup.openAiKeyLink')}
              </a>
            )}
          </span>
          <Input
            variant="secondary"
            aria-label={t('settings.modelSettings.modelApiKey')}
            type="password"
            autoComplete="new-password"
            required={!useManualFields}
            disabled={busy}
            value={usingSavedKey ? '••••••••••••' : keyText}
            onFocus={(event) => {
              if (usingSavedKey) event.target.select();
            }}
            onChange={(event) => {
              setRawKey(event.target.value.replaceAll('•', ''));
              setEditingKey(true);
              if (!useManualFields) clearCatalog();
              else setError('');
            }}
          />
          {usingSavedKey && (
            <small className="settings-form-description">
              {t('settings.modelSettings.savedGptKey')}
            </small>
          )}
        </label>
        {discovering && !discoveredIds && (
          <p role="status">
            <LoadingLabel>{t('settings.modelSettings.loadingGpt')}</LoadingLabel>
          </p>
        )}
        {isOpenAi &&
          discoveredIds &&
          (discoveredIds.length > 0 ? (
            <div
              role="group"
              aria-label={t('settings.modelSettings.gptModels')}
              className="gpt-model-options"
            >
              {discoveredIds.map((id) => {
                const added = openAiItems.some((item) => item.model === id);
                return (
                  <Checkbox
                    key={id}
                    isSelected={added || selectedModels.includes(id)}
                    isDisabled={added || busy}
                    onChange={(checked) => {
                      setSelectedModels((current) => {
                        const next = checked
                          ? [...current, id]
                          : current.filter((item) => item !== id);
                        if (!nameEdited && next.length === 1) setName(next[0]!);
                        return next;
                      });
                    }}
                  >
                    <Checkbox.Content className="gpt-model-option">
                      <Checkbox.Control>
                        <Checkbox.Indicator />
                      </Checkbox.Control>
                      <Label>
                        <span>{id}</span>
                        {added && <small>{t('settings.modelSettings.gptAlreadyAdded')}</small>}
                      </Label>
                    </Checkbox.Content>
                  </Checkbox>
                );
              })}
            </div>
          ) : (
            <FeedbackToast blocking>{t('settings.modelSettings.gptEmpty')}</FeedbackToast>
          ))}
        {isOpenAi && !usingSavedKey && selectedModels.length === 1 && (
          <>
            <label className="settings-form-field">
              {t('settings.modelSettings.displayName')}
              <Input
                variant="secondary"
                aria-label={t('settings.modelSettings.modelDisplayName')}
                value={name}
                required
                maxLength={256}
                disabled={busy}
                onChange={(event) => {
                  setName(event.target.value);
                  setNameEdited(true);
                }}
              />
            </label>
            <MaxOutputTokensField
              protocol="responses"
              value={maxOutputTokens}
              disabled={busy}
              onChange={setMaxOutputTokens}
            />
          </>
        )}
        {!isOpenAi && !useManualFields && discoveredIds && discoveredIds.length > 0 && (
          <>
            <UiSelect
              label={t('settings.modelSettings.modelId')}
              accessibleLabel={t('settings.modelSettings.modelId')}
              value={effectiveModel}
              disabled={busy}
              options={discoveredIds.map((id) => ({ label: id, value: id }))}
              onChange={(id) => {
                setModel(id);
                if (!nameEdited) setName(id);
              }}
            />
            <label className="settings-form-field">
              {t('settings.modelSettings.displayName')}
              <Input
                variant="secondary"
                aria-label={t('settings.modelSettings.modelDisplayName')}
                value={name}
                required
                maxLength={256}
                disabled={busy}
                onChange={(event) => {
                  setName(event.target.value);
                  setNameEdited(true);
                }}
              />
            </label>
            <MaxOutputTokensField
              protocol={protocol}
              value={maxOutputTokens}
              disabled={busy}
              onChange={setMaxOutputTokens}
            />
          </>
        )}
        {useManualFields && (
          <>
            <label className="settings-form-field">
              {t('settings.modelSettings.modelId')}
              <Input
                variant="secondary"
                aria-label={t('settings.modelSettings.modelId')}
                value={model}
                required
                maxLength={256}
                placeholder={t('settings.modelSettings.modelIdFromTheProvider')}
                disabled={busy}
                onChange={(event) => {
                  const next = event.target.value;
                  setModel(next);
                  if (!nameEdited) setName(next);
                }}
              />
            </label>
            <label className="settings-form-field">
              {t('settings.modelSettings.displayName')}
              <Input
                variant="secondary"
                aria-label={t('settings.modelSettings.modelDisplayName')}
                value={name}
                required
                maxLength={256}
                disabled={busy}
                onChange={(event) => {
                  setName(event.target.value);
                  setNameEdited(true);
                }}
              />
            </label>
            <MaxOutputTokensField
              protocol={protocol}
              value={maxOutputTokens}
              disabled={busy}
              onChange={setMaxOutputTokens}
            />
          </>
        )}
        {error && <FeedbackToast tone="danger">{error}</FeedbackToast>}
        {usingSavedKey && error && !discoveredIds && (
          <div>
            <button
              className="pill"
              type="button"
              disabled={busy}
              onClick={() => setAttempt((current) => current + 1)}
            >
              {t('settings.modelSettings.gptRetry')}
            </button>
          </div>
        )}
      </>
    ),
  };
}
