import { Button } from '@heroui/react/button';
import type { RuntimeModelConfiguration, RuntimeModelProtocol } from '@hi-harness/contracts';
import { useEffect, useRef, useState } from 'react';
import { client } from '../../host/chat-client.js';
import { t } from '../../i18n/locale.js';
import { Icon } from '../../ui/components.js';
import { HoverPopover, useRowPopover } from '../../ui/hover-popover.js';
import { OverlayPresence } from '../../ui/overlay-presence.js';
import { FeedbackToast, useResultToast } from '../../ui/result-toast.js';
import { SetupModelCheck } from '../onboarding/setup-model-card.js';
import { SettingsChoice } from '../settings/settings-choice.js';
import { SettingsFieldGroup } from '../settings/settings-field-group.js';
import { SettingsFormDialog } from '../settings/settings-form-dialog.js';
import { SettingsFormRow } from '../settings/settings-form-row.js';
import {
  MaxOutputTokensField,
  modelConfigurationError,
  parseMaxOutputTokens,
  useCustomModelForm,
} from './custom-model-setup.js';
import { SidechatTitleModelSetting } from './sidechat-title-model.js';

export { MaxOutputTokensField, parseMaxOutputTokens };

export function RuntimeConversationModels({
  title,
  kind,
  onModelsChanged,
  label,
  value,
  options,
  placeholder,
  disabled,
  busy,
  error,
  nextRunNote,
  onSave,
}: {
  title: string;
  kind: string;
  onModelsChanged(): void;
  label: string;
  value: string;
  options: readonly { value: string; label: string; detail?: string; disabled?: boolean }[];
  placeholder: string;
  disabled: boolean;
  busy: boolean;
  error: string;
  nextRunNote: string;
  onSave(key: string): Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const [catalogRevision, setCatalogRevision] = useState(0);
  const { showToast, toast } = useResultToast();
  const selected = options.find((option) => option.value === value);
  const customTitle = t('settings.modelSettings.customModels');
  return (
    <SettingsFieldGroup
      title={t('settings.models.conversationGroup')}
      cardClassName="settings-form-group settings-rows-card runtime-conversation-models"
    >
      <SettingsFormRow
        label={title}
        description={nextRunNote || t('settings.models.conversationHelp')}
        action={
          <SettingsChoice
            label={label}
            value={value}
            options={options}
            placeholder={placeholder}
            disabled={disabled || busy || !options.some((option) => !option.disabled)}
            leading={<SetupModelCheck ready={Boolean(selected && !selected.disabled && !error)} />}
            onChange={async (key) => {
              if (await onSave(key)) showToast(t('settings.modelSettings.modelSaved'));
            }}
          />
        }
      />
      <SidechatTitleModelSetting catalogRevision={catalogRevision} />
      {(kind === 'codex' || kind === 'pi') && (
        <Button
          variant="ghost"
          className="settings-navigation-row"
          aria-haspopup="dialog"
          onPress={() => setEditing(true)}
        >
          <span className="settings-form-label">{customTitle}</span>
          <span className="settings-navigation-action">{t('settings.models.manage')}</span>
        </Button>
      )}
      {error && <FeedbackToast tone="danger">{error}</FeedbackToast>}
      <OverlayPresence>
        {editing && (
          <ModelSettingsPanel
            dialog={{ onClose: () => setEditing(false), initialView: 'list' }}
            protocols={kind === 'codex' ? ['responses'] : ['responses', 'chat-completions']}
            onChanged={() => {
              setCatalogRevision((revision) => revision + 1);
              onModelsChanged();
            }}
          />
        )}
      </OverlayPresence>
      {toast}
    </SettingsFieldGroup>
  );
}

type PanelModalView =
  | { kind: 'list' }
  | { kind: 'add'; returnToList: boolean }
  | { kind: 'edit'; item: RuntimeModelConfiguration; returnToList: boolean }
  | { kind: 'delete'; item: RuntimeModelConfiguration; returnToList: boolean };

export function ModelSettingsPanel({
  protocols,
  onChanged,
  actionsOnly = false,
  dialog,
}: {
  protocols: readonly RuntimeModelProtocol[];
  onChanged(): void;
  actionsOnly?: boolean;
  dialog?: { onClose(): void; initialView?: 'add' | 'list' };
}) {
  const [items, setItems] = useState<RuntimeModelConfiguration[]>([]);
  const [view, setView] = useState<PanelModalView | undefined>(() =>
    dialog
      ? dialog.initialView === 'list'
        ? { kind: 'list' }
        : { kind: 'add', returnToList: false }
      : undefined,
  );
  const [formNonce, setFormNonce] = useState(0);
  const menuFor = useRowPopover();
  const addButton = useRef<HTMLButtonElement>(null);
  const rowButtons = useRef(new Map<string, HTMLButtonElement>());
  const dialogBody = useRef<HTMLDivElement>(null);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');
  const { showToast, toast } = useResultToast();

  async function refresh() {
    setError('');
    try {
      setItems(await client.modelConfigurations());
    } catch (err) {
      setError(modelConfigurationError(err));
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  function focusDialogContent() {
    requestAnimationFrame(() => {
      const dialogElement = dialogBody.current?.closest('dialog');
      if (!dialogElement) return;
      const first = dialogElement.querySelector<HTMLElement>(
        '.settings-form-body :is(input:not([type="hidden"]), textarea, select, [role="combobox"]):not(:disabled):not([hidden])',
      );
      const target =
        first && !first.matches('select, [role="combobox"]')
          ? first
          : dialogElement.querySelector<HTMLElement>('h2');
      target?.focus({ preventScroll: true });
    });
  }

  function openAdd(returnToList: boolean) {
    setError('');
    setFormNonce((n) => n + 1);
    setView({ kind: 'add', returnToList });
    if (returnToList) focusDialogContent();
  }

  function openEdit(item: RuntimeModelConfiguration, returnToList: boolean) {
    setError('');
    setFormNonce((n) => n + 1);
    setView({ kind: 'edit', item, returnToList });
    if (returnToList) focusDialogContent();
  }

  function openDelete(item: RuntimeModelConfiguration, returnToList: boolean) {
    setError('');
    setView({ kind: 'delete', item, returnToList });
    if (returnToList) focusDialogContent();
  }

  function finishSave() {
    if (dialog) {
      setView({ kind: 'list' });
      requestAnimationFrame(() => addButton.current?.focus({ preventScroll: true }));
    } else {
      setView(undefined);
    }
  }

  const editingValue = view?.kind === 'edit' ? view.item : null;
  const resetKey = `${formNonce}:${editingValue?.id ?? 'add'}`;
  const form = useCustomModelForm({
    active: view?.kind === 'add' || view?.kind === 'edit',
    resetKey,
    value: editingValue,
    items,
    protocols,
    onSaved: async () => {
      await refresh();
      showToast(t('settings.modelSettings.modelSaved'));
      onChanged();
      finishSave();
    },
    onImported: async (count) => {
      await refresh();
      showToast(t('settings.modelSettings.importedGptCount', { count }));
      onChanged();
      finishSave();
    },
  });

  async function remove(item: RuntimeModelConfiguration) {
    setDeleting(true);
    setError('');
    try {
      await client.deleteModelConfiguration(item.id, item.revision);
      setItems((current) => current.filter((model) => model.id !== item.id));
      await refresh();
      onChanged();
      if (dialog) setView({ kind: 'list' });
      else setView(undefined);
      // The More button for the deleted model is gone when returning to the list.
      requestAnimationFrame(() => addButton.current?.focus({ preventScroll: true }));
    } catch (err) {
      setError(modelConfigurationError(err));
    } finally {
      setDeleting(false);
    }
  }

  const title = t(
    actionsOnly ? 'settings.runtimeModels.configured' : 'settings.modelSettings.customModels',
  );
  const configuredItems = items.filter((item) => protocols.includes(item.protocol));
  const busy = deleting || form.busy;

  function renderModelList(inDialog: boolean) {
    return (
      <>
        {error && <FeedbackToast blocking>{error}</FeedbackToast>}
        {toast}
        {!error && configuredItems.length === 0 && (
          <p className="settings-empty">{t('settings.modelSettings.noCustomModelsYet')}</p>
        )}
        <div className="model-settings-list">
          {configuredItems.map((item) => {
            const menuLabel = t('settings.modelSettings.moreActions', { name: item.name });
            return (
              <article key={item.id} className="model-settings-row">
                <button
                  type="button"
                  ref={(node) => {
                    if (node) rowButtons.current.set(item.id, node);
                    else rowButtons.current.delete(item.id);
                  }}
                  className="model-row-edit"
                  aria-haspopup={inDialog ? undefined : 'dialog'}
                  aria-label={t('settings.modelSettings.editNamedModel', { name: item.name })}
                  aria-describedby={`model-summary-${item.id}`}
                  disabled={busy}
                  onClick={(event) => {
                    event.currentTarget.focus({ preventScroll: true });
                    openEdit(item, inDialog);
                  }}
                >
                  <strong>{item.name}</strong>
                  <span id={`model-summary-${item.id}`}>
                    <span>
                      {item.model} /{' '}
                      {item.protocol === 'responses' ? 'Responses' : 'Chat Completions'}
                      {item.maxOutputTokens !== undefined &&
                        ' / ' +
                          t('settings.modelSettings.maxOutputTokensSummary', {
                            count: item.maxOutputTokens,
                          })}
                    </span>
                    <small>
                      {item.baseUrl}
                      {item.hasApiKey ? t('settings.modelSettings.savedApiKey') : ''}
                    </small>
                  </span>
                </button>
                <HoverPopover
                  {...menuFor(item.id)}
                  kind="menu"
                  label={menuLabel}
                  className="model-actions-popover"
                  trigger={
                    <button
                      type="button"
                      className="icon-button model-row-more"
                      aria-label={menuLabel}
                      disabled={busy}
                    >
                      <Icon name="more" />
                    </button>
                  }
                >
                  {(close) => (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        close();
                        openDelete(item, inDialog);
                      }}
                    >
                      <Icon name="trash" />
                      {t('settings.modelSettings.delete')}
                    </button>
                  )}
                </HoverPopover>
              </article>
            );
          })}
        </div>
      </>
    );
  }

  function handleModalClose(currentView: PanelModalView) {
    if (currentView.kind !== 'list' && currentView.returnToList) {
      const editedId = currentView.kind === 'edit' ? currentView.item.id : undefined;
      setError('');
      setView({ kind: 'list' });
      requestAnimationFrame(() => {
        const target =
          (editedId ? rowButtons.current.get(editedId) : undefined) ?? addButton.current;
        target?.focus({ preventScroll: true });
      });
      return;
    }
    if (dialog) dialog.onClose();
    else setView(undefined);
  }

  function renderModal(currentView: PanelModalView) {
    const className = [
      'setup-custom-model-dialog',
      currentView.kind === 'delete' && 'model-delete-dialog',
    ]
      .filter(Boolean)
      .join(' ');

    if (currentView.kind === 'list') {
      return (
        <SettingsFormDialog
          className={className}
          title={t('settings.modelSettings.customModels')}
          footerActions={
            <button
              type="button"
              ref={addButton}
              className="pill primary"
              disabled={busy}
              onClick={() => openAdd(true)}
            >
              {t('settings.modelSettings.addModel')}
            </button>
          }
          onClose={() => handleModalClose(currentView)}
        >
          <div ref={dialogBody} style={{ display: 'contents' }}>
            {renderModelList(true)}
          </div>
        </SettingsFormDialog>
      );
    }

    if (currentView.kind === 'delete') {
      return (
        <SettingsFormDialog
          className={className}
          title={t('settings.modelSettings.confirmDeletion')}
          onClose={() => handleModalClose(currentView)}
          submitLabel={t('settings.modelSettings.delete')}
          busy={deleting}
          onSubmit={() => remove(currentView.item)}
        >
          <div ref={dialogBody} style={{ display: 'contents' }}>
            {error && <FeedbackToast tone="danger">{error}</FeedbackToast>}
            <p>{t('settings.modelSettings.deleteNamedModel', { name: currentView.item.name })}</p>
          </div>
        </SettingsFormDialog>
      );
    }

    const isAdd = currentView.kind === 'add';
    const showManageSwitch =
      Boolean(dialog) && isAdd && !currentView.returnToList && configuredItems.length > 0;

    return (
      <SettingsFormDialog
        className={className}
        title={t(isAdd ? 'settings.modelSettings.addModel' : 'settings.modelSettings.editModel')}
        description={
          Boolean(dialog) && isAdd && !currentView.returnToList
            ? t('settings.modelSettings.setupDescription')
            : undefined
        }
        leadingAction={
          showManageSwitch ? (
            <button
              type="button"
              className="pill"
              disabled={form.busy}
              onClick={() => {
                setError('');
                setView({ kind: 'list' });
                requestAnimationFrame(() => addButton.current?.focus({ preventScroll: true }));
              }}
            >
              {t('settings.modelSettings.manageModels')}
            </button>
          ) : undefined
        }
        onClose={() => handleModalClose(currentView)}
        onSubmit={() => form.onSubmit()}
        submitLabel={form.submitLabel}
        submitDisabled={form.submitDisabled}
        busy={form.busy}
      >
        <div ref={dialogBody} style={{ display: 'contents' }}>
          {toast}
          {form.content}
        </div>
      </SettingsFormDialog>
    );
  }

  if (dialog) {
    return renderModal(view ?? { kind: 'list' });
  }

  const actionGroup = (
    <div className="model-settings-actions">
      <button
        type="button"
        ref={addButton}
        className={actionsOnly ? 'pill' : 'pill primary'}
        disabled={busy}
        onClick={() => openAdd(false)}
      >
        {t('settings.modelSettings.addModel')}
      </button>
    </div>
  );

  const modal = <OverlayPresence>{view && renderModal(view)}</OverlayPresence>;

  return actionsOnly ? (
    <section className="model-settings embedded" aria-label={title}>
      <header className="model-settings-header">
        <h3>{title}</h3>
        {actionGroup}
      </header>
      {error && <FeedbackToast blocking>{error}</FeedbackToast>}
      {toast}
      {modal}
    </section>
  ) : (
    <SettingsFieldGroup
      title={title}
      cardClassName="model-settings"
      headingInside
      actions={actionGroup}
    >
      {renderModelList(false)}
      {modal}
    </SettingsFieldGroup>
  );
}
