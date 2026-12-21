import { ModelSettingsPanel } from '../src/renderer/pages/models/model-settings.js';
import { DesktopToastLayer, FeedbackToast } from '../src/renderer/ui/result-toast.js';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ChatView } from '../src/renderer/pages/chat/chat';
import { client } from '../src/renderer/host/chat-client';
import { SettingsDetailContext } from '../src/renderer/ui/components';
import { initializeLanguage, t } from '../src/renderer/i18n/locale';
import { SettingsFormDialog } from '../src/renderer/pages/settings/settings-form-dialog';
import { SettingsDialog } from '../src/renderer/pages/settings/settings';

const chat = {
  conversationId: 'fixture',
  profileId: 'codex',
  kind: 'codex',
  purpose: 'main',
  model: { id: 'fixture' },
  messages: [],
  events: [],
  runs: [],
  status: 'running',
  runId: 'run',
  canSend: true,
};
const noop = () => {};
function ChatWithSettings({ initialChat = chat }) {
  const [page, setPage] = useState(null);
  const [models, setModels] = useState(null);
  const [runtime, setRuntime] = useState(null);
  const [host, setHost] = useState(null);
  const close = () => setPage(null);
  return (
    <>
      <button id="open-settings" onClick={() => setPage('about')}>
        Settings
      </button>
      <ChatView
        desktopMain
        agentName="Fixture"
        initialChat={initialChat}
        harnessRevision={0}
        modelSettingsRevision={0}
        modelSettingsContainer={models}
        runtimeSettingsContainer={runtime}
        onOpenSettings={setPage}
      />
      {page && (
        <SettingsDetailContext.Provider value={{ host, closeSettings: close }}>
          <SettingsDialog
            page={page}
            onNavigate={setPage}
            onClose={close}
            extraPages={[]}
            storageSpaceAvailable={false}
            runtimeCountRef={noop}
            detailHostRef={setHost}
          >
            {page === 'models' && <div ref={setModels} />}
            {page === 'runtime' && <div ref={setRuntime} />}
          </SettingsDialog>
        </SettingsDetailContext.Provider>
      )}
    </>
  );
}

const lightweightModels = [
  {
    selection: { configurationId: 'bfc42657-7687-44b4-b997-c983691fc8dd', model: 'flash' },
    label: 'Saved Flash',
  },
  { selection: { profileId: 'codex', model: 'mini' }, label: 'Native Mini' },
  { selection: { accountProviderId: 'edition', model: 'fast' }, label: 'Account Fast' },
];
let titleModel = null;
let availableTitleModels = lightweightModels;
let rejectTitleSave = false;
const titleWrites = [];
client.sidechatTitleSettings = async () => ({ model: titleModel });
client.outputReviewModels = async () => ({ options: availableTitleModels, incomplete: false });
client.saveSidechatTitleSettings = async (input) => {
  if (rejectTitleSave) {
    rejectTitleSave = false;
    throw Error('unavailable');
  }
  titleWrites.push(input);
  titleModel = input.model;
  return input;
};

async function verifyTitleModel(language) {
  localStorage.setItem('hh.desktop.language', language);
  initializeLanguage();
  client.profiles = async () => [{ profileId: 'codex', kind: 'codex', availability: 'ready' }];
  client.models = async () => [];
  client.watch = () => ({ close: noop, refresh: noop });
  const label = language === 'en' ? 'Side chat title model' : '旁聊标题模型';
  const follow = language === 'en' ? 'Use the first-turn model' : '使用首轮对话的模型';
  const root = createRoot(document.querySelector('#root'));
  const press = (element) => act(async () => element.click());
  async function open() {
    await press(document.querySelector('#open-settings'));
    await press(
      [...document.querySelectorAll('dialog[open] nav button')].find(
        (button) => button.textContent === t('settings.nav.models'),
      ),
    );
    const row = [...document.querySelectorAll('dialog[open] .settings-form-row')].find(
      (item) => item.querySelector('h3')?.textContent === label,
    );
    if (!row) throw Error('Missing ' + label + ' under Settings → Models');
    const select = row.querySelector('select');
    if (!select) throw Error('Missing model selector');
    return select;
  }
  async function selectOption(select, optionLabel) {
    const choice = [...select.options].find((option) => option.text === optionLabel);
    if (!choice) throw Error('Missing title model choice ' + optionLabel);
    await act(async () => {
      select.value = choice.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }
  try {
    await act(async () => root.render(<ChatWithSettings />));
    const select = await open();
    if (select.selectedOptions[0]?.text !== follow) throw Error('Missing first-turn model default');
    for (const model of lightweightModels) await selectOption(select, model.label);
    await press(document.querySelector('dialog[open] .settings-heading-actions button'));
    const reopened = await open();
    if (reopened.selectedOptions[0]?.text !== 'Account Fast')
      throw Error('Title model was not restored');
    rejectTitleSave = true;
    await selectOption(reopened, follow);
    if (reopened.selectedOptions[0]?.text !== 'Account Fast')
      throw Error('Unconfirmed save changed the persisted choice');
    await press(document.querySelector('dialog[open] .settings-heading-actions button'));
    availableTitleModels = [];
    const unavailable = await open();
    if (unavailable.selectedOptions[0]?.text !== 'fast')
      throw Error('Missing saved choice when the catalog is empty');
    await selectOption(unavailable, follow);
    const expected = [
      ...lightweightModels.map(({ selection }) => ({ model: selection })),
      { model: null },
    ];
    if (JSON.stringify(titleWrites.splice(0)) !== JSON.stringify(expected))
      throw Error('Incorrect title model save or reset');
  } finally {
    availableTitleModels = lightweightModels;
    await act(async () => root.unmount());
  }
}

async function verify(language, replyAt) {
  window.__hhDesktopLanguage = language;
  localStorage.setItem('hh.desktop.language', language);
  initializeLanguage();
  if (document.documentElement.lang !== language) throw new Error('Unexpected display language');
  const probe = Promise.withResolvers();
  client.profiles = () => probe.promise;
  client.watch = () => ({ close: noop, refresh: noop });
  client.models = async () => [];
  client.interrupt = async () => {
    throw new Error('fixture interrupt failed');
  };
  const root = createRoot(document.querySelector('#root'));
  const click = (selector) => act(async () => document.querySelector(selector).click());
  const alerts = (selector) =>
    [...document.querySelectorAll(selector)].map((el) => el.textContent.trim());
  function expectAlerts(selector, expected) {
    const actual = alerts(selector);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new Error(language + ' ' + selector + ': ' + JSON.stringify(actual));
    }
  }
  const settingsAlert =
    'dialog[open] [data-slot="toast"]:not([data-exiting]) [data-slot="toast-title"]';
  const chatAlert =
    'body > [data-slot="toast-region"] [data-slot="toast"]:not([data-exiting]) [data-slot="toast-title"]';
  const warning = t('desktop.chat.selectedAssistantUnavailable');
  const stopError = t('desktop.chat.stopUnconfirmed');
  const close = () => click('dialog[open] .settings-heading-actions button');
  async function openModels() {
    await click('#open-settings');
    if (document.activeElement !== document.querySelector('#settings-title'))
      throw new Error('Settings should focus its title on open');
    const buttons = document.querySelectorAll('.settings-sidebar nav button');
    await act(async () =>
      [...buttons].find((button) => button.textContent === t('settings.nav.models')).click(),
    );
  }
  try {
    await act(async () =>
      root.render(
        <>
          <ChatWithSettings />
          <DesktopToastLayer />
        </>,
      ),
    );
    expectAlerts(chatAlert, []);
    if (replyAt !== 'chat') await openModels();
    if (replyAt === 'after-close') await close();
    await act(async () =>
      probe.resolve([{ profileId: 'codex', kind: 'codex', availability: 'unavailable' }]),
    );
    if (replyAt === 'chat') {
      expectAlerts(chatAlert, [warning]);
      await openModels();
    }
    if (replyAt !== 'after-close') {
      expectAlerts(settingsAlert, [warning]);
      await close();
    }
    if (document.querySelector('dialog[open]')) throw new Error('Settings is still open');
    expectAlerts(chatAlert, []);
    await click('.stop-execution');
    expectAlerts(chatAlert, [stopError]);
    await openModels();
    expectAlerts(settingsAlert, [warning]);
    await close();
    expectAlerts(chatAlert, [stopError]);
  } finally {
    await act(async () => root.unmount());
  }
}

async function verifyMissingRuntime(language) {
  window.__hhDesktopLanguage = language;
  localStorage.setItem('hh.desktop.language', language);
  initializeLanguage();
  client.profiles = async () => [];
  client.mainConversation = async () => undefined;
  client.watch = () => ({ close: noop, refresh: noop });
  const root = createRoot(document.querySelector('#root'));
  try {
    await act(async () =>
      root.render(
        <>
          <ChatWithSettings initialChat={null} />
          <DesktopToastLayer />
        </>,
      ),
    );
    await act(async () => document.querySelector('#open-settings').click());
    const settings = document.querySelector('dialog[open]');
    await act(async () =>
      [...settings.querySelectorAll('nav button')]
        .find((button) => button.textContent === t('settings.nav.runtime'))
        .click(),
    );
    const toast = settings.querySelector('[data-slot="toast"].toast--danger');
    const message = t('desktop.chat.noAssistant');
    if (toast?.querySelector('[data-slot="toast-title"]')?.textContent !== message)
      throw new Error('Runtime settings should show the missing assistant as a danger toast');
    await act(async () => toast.querySelector('[data-slot="toast-close"]').click());
    if (
      settings.querySelector('.settings-body').innerText.includes(message) ||
      settings.querySelector('[data-slot="toast"]:not([data-exiting])')
    )
      throw new Error('Runtime error should disappear when dismissed');
  } finally {
    await act(async () => root.unmount());
  }
}

async function verifyModelDialogReturnFocus() {
  const settings = document.createElement('dialog');
  const back = document.createElement('button');
  const catalog = document.createElement('button');
  settings.append(back, catalog);
  document.body.append(settings);
  settings.showModal();
  // On macOS a pointer can open the catalog while Back still owns keyboard focus.
  back.focus();
  const root = createRoot(document.querySelector('#root'));
  try {
    await act(async () =>
      root.render(
        <SettingsFormDialog title="Models" returnFocusTo={catalog} onClose={noop}>
          Models
        </SettingsFormDialog>,
      ),
    );
    await act(async () => root.render(null));
    if (document.activeElement !== catalog) throw new Error('Focus did not return to the catalog');
  } finally {
    await act(async () => root.unmount());
    settings.close();
    settings.remove();
  }
}

async function verifyToastLifetime() {
  const root = createRoot(document.querySelector('#root'));
  const toast = (variant) =>
    document.querySelector(`[data-slot="toast"].toast--${variant}:not([data-exiting])`);
  try {
    await act(async () =>
      root.render(
        <>
          <DesktopToastLayer />
          <FeedbackToast>Saved</FeedbackToast>
          <FeedbackToast blocking>Permission required</FeedbackToast>
        </>,
      ),
    );
    if (!toast('default') || !toast('danger')) throw new Error('Unexpected toast variants');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 5600)));
    if (toast('default') || !toast('danger')) throw new Error('Unexpected toast lifetime');
    await act(async () => toast('danger').querySelector('[data-slot="toast-close"]').click());
    if (toast('danger')) throw new Error('Blocking toast did not dismiss');
  } finally {
    await act(async () => root.unmount());
  }
}

async function verifyUnifiedCustomModelFlow(language) {
  window.__hhDesktopLanguage = language;
  localStorage.setItem('hh.desktop.language', language);
  initializeLanguage();
  const saved = [];
  const discoverCalls = [];
  client.profiles = async () => [{ profileId: 'pi', kind: 'pi', availability: 'ready' }];
  client.models = async () => [];
  client.watch = () => ({ close: noop, refresh: noop });
  client.modelConfigurations = async () => [...saved];
  client.discoverGptModels = async (credential) => {
    discoverCalls.push(credential);
    return ['gpt-5', 'gpt-5-mini', 'gpt-5-nano'];
  };
  client.importGptModels = async (credential, models) => {
    if (!('apiKey' in credential) && !('configurationId' in credential))
      throw new Error('Missing GPT import credential');
    let added = 0;
    for (const id of models) {
      if (saved.some((row) => row.model === id)) continue;
      saved.push({
        id: crypto.randomUUID(),
        revision: 1,
        name: id,
        model: id,
        protocol: 'responses',
        baseUrl: 'https://api.openai.com/v1',
        hasApiKey: true,
      });
      added++;
    }
    return { added };
  };
  client.saveModelConfiguration = async ({ apiKey, expectedRevision, ...row }) => {
    const idx = saved.findIndex((item) => item.id === row.id);
    const prev = idx >= 0 ? saved[idx] : undefined;
    const next = {
      ...row,
      ...(row.maxOutputTokens ? { maxOutputTokens: row.maxOutputTokens } : {}),
      revision: (expectedRevision ?? 0) + 1,
      hasApiKey: apiKey === undefined ? Boolean(prev?.hasApiKey) : Boolean(apiKey),
    };
    if (idx >= 0) saved[idx] = next;
    else saved.push(next);
    return next;
  };
  client.deleteModelConfiguration = async (id) => {
    const idx = saved.findIndex((item) => item.id === id);
    if (idx >= 0) saved.splice(idx, 1);
  };

  const setInput = async (input, value) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    await act(async () => {
      setter.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
  };
  const press = (element) =>
    act(async () => {
      element.click();
    });

  // 1. Settings -> Models -> Custom models -> Manage: single non-stacked dialog for batch import, manual custom entry, and edit.
  const root = createRoot(document.querySelector('#root'));
  try {
    await act(async () =>
      root.render(
        <>
          <ChatWithSettings initialChat={{ ...chat, profileId: 'pi', kind: 'pi' }} />
          <DesktopToastLayer />
        </>,
      ),
    );
    await press(document.querySelector('#open-settings'));
    await press(
      [...document.querySelectorAll('dialog[open] nav button')].find(
        (button) => button.textContent === t('settings.nav.models'),
      ),
    );
    const manageRow = [...document.querySelectorAll('dialog[open] .settings-navigation-row')].find(
      (button) => button.textContent.includes(t('settings.modelSettings.customModels')),
    );
    if (!manageRow) throw new Error('Missing Custom models row');
    await press(manageRow);

    const openCustomDialogs = () =>
      document.querySelectorAll('dialog.setup-custom-model-dialog[open]');
    if (openCustomDialogs().length !== 1)
      throw new Error('Expected exactly one custom model dialog on Manage');
    const modal = openCustomDialogs()[0];
    if (
      [...modal.querySelectorAll('button')].some(
        (b) => b.textContent === t('settings.modelSettings.importGpt'),
      )
    )
      throw new Error('Separate Import GPT models launcher button should not appear');

    // Switch in place to Add model (same <dialog> instance, no stacked modal).
    const addBtn = [...modal.querySelectorAll('.settings-form-actions button')].find(
      (b) => b.textContent === t('settings.modelSettings.addModel'),
    );
    await press(addBtn);
    if (openCustomDialogs().length !== 1 || openCustomDialogs()[0] !== modal)
      throw new Error('Add model should transition in place within the same dialog');

    // Batch import 2 OpenAI GPT models in the unified flow.
    const apiKeyInput = modal.querySelector('input[type="password"]');
    await setInput(apiKeyInput, 'sk-test-openai');
    await press(modal.querySelector('button[type="submit"]'));

    const checkboxes = [...modal.querySelectorAll('.gpt-model-options input[type="checkbox"]')];
    if (checkboxes.length !== 3) throw new Error('Expected 3 discovered GPT models');
    await press(checkboxes[0]);
    await press(checkboxes[1]);
    const submitBtn = modal.querySelector('button[type="submit"]');
    if (submitBtn.textContent !== t('settings.modelSettings.gptImportSelected', { count: 2 }))
      throw new Error('Expected batch import submit label, got: ' + submitBtn.textContent);
    await press(submitBtn);

    // Returned in place to list view with 2 imported rows.
    if (modal.querySelectorAll('.model-settings-row').length !== 2)
      throw new Error('Expected 2 imported GPT model rows');

    // Reopen Add model: saved OpenAI key auto-discovers catalog and marks the 2 models as already added.
    const addAgain = [...modal.querySelectorAll('.settings-form-actions button')].find(
      (b) => b.textContent === t('settings.modelSettings.addModel'),
    );
    await press(addAgain);
    if (!discoverCalls.some((c) => 'configurationId' in c))
      throw new Error('Expected saved OpenAI configurationId reuse');
    const afterImportBoxes = [
      ...modal.querySelectorAll('.gpt-model-options input[type="checkbox"]'),
    ];
    if (
      !afterImportBoxes[0]?.disabled ||
      !afterImportBoxes[1]?.disabled ||
      afterImportBoxes[2]?.disabled
    )
      throw new Error(
        'Already-added OpenAI models should be disabled while remaining models stay selectable',
      );

    // Switch provider to Custom compatible service, test manual -> catalog mode switch clears stale model ID, then save a manual model in place.
    const providerSelect = modal.querySelector('select');
    await act(async () => {
      providerSelect.value = 'custom';
      providerSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const findModeToggle = (key) =>
      [...modal.querySelectorAll('.settings-form-body button')].find(
        (b) => b.textContent === t(key),
      );
    await press(findModeToggle('settings.modelSettings.enterModelManually'));
    await setInput(modal.querySelector('input[type="url"]'), 'https://models.example/v1');
    await setInput(
      modal.querySelector(`input[aria-label="${t('settings.modelSettings.modelId')}"]`),
      'stale-manual-model',
    );
    // Switch back to catalog mode: loading 3 different models must leave Save disabled until one is chosen.
    await press(findModeToggle('settings.modelSettings.loadModelsFromService'));
    await setInput(modal.querySelector('input[type="password"]'), 'sk-custom-service');
    await press(modal.querySelector('button[type="submit"]'));
    if (!modal.querySelector('button[type="submit"]')?.disabled)
      throw new Error(
        'Save model must stay disabled after manual -> catalog switch until a catalog model is selected',
      );
    // Switch back to manual mode and save release-assistant cleanly.
    await press(findModeToggle('settings.modelSettings.enterModelManually'));
    const modelIdInput = modal.querySelector(
      `input[aria-label="${t('settings.modelSettings.modelId')}"]`,
    );
    await setInput(modelIdInput, 'release-assistant');
    const displayNameInput = modal.querySelector(
      `input[aria-label="${t('settings.modelSettings.modelDisplayName')}"]`,
    );
    await setInput(displayNameInput, 'Release assistant');
    await press(modal.querySelector('button[type="submit"]'));

    if (modal.querySelectorAll('.model-settings-row').length !== 3)
      throw new Error('Expected 3 configured rows after manual custom model save');

    // Regression: slow auto-triggered OpenAI catalog discovery must not lock Provider, API key, Cancel, or Close, nor leak stale results after switching providers.
    let pendingDiscovery = Promise.withResolvers();
    client.discoverGptModels = (credential) => {
      discoverCalls.push(credential);
      return pendingDiscovery.promise;
    };
    const addWhileSlow = [...modal.querySelectorAll('.settings-form-actions button')].find(
      (b) => b.textContent === t('settings.modelSettings.addModel'),
    );
    await press(addWhileSlow);
    const slowProviderSelect = modal.querySelector('select');
    const slowApiKeyInput = modal.querySelector('input[type="password"]');
    const slowCancelBtn = [...modal.querySelectorAll('.settings-form-actions button')].find(
      (b) => b.textContent === t('desktop.action.cancel'),
    );
    const slowCloseBtn = modal.querySelector('.settings-form-heading button');
    if (!modal.querySelector('button[type="submit"]')?.disabled)
      throw new Error(
        'Primary submit button should be disabled while catalog discovery is pending',
      );
    if (
      slowProviderSelect?.disabled ||
      slowApiKeyInput?.disabled ||
      slowCancelBtn?.disabled ||
      slowCloseBtn?.disabled
    )
      throw new Error(
        'Catalog discovery must not lock Provider, API key, Cancel, or Close controls',
      );
    await act(async () => {
      slowProviderSelect.value = 'https://api.deepseek.com/v1';
      slowProviderSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => {
      pendingDiscovery.resolve(['gpt-5', 'gpt-5-mini']);
    });
    if (modal.querySelector('.gpt-model-options'))
      throw new Error('Stale OpenAI discovery result leaked after switching provider to DeepSeek');
    // Also verify Cancel closes Add model immediately even while a discovery request is in flight.
    pendingDiscovery = Promise.withResolvers();
    await setInput(modal.querySelector('input[type="password"]'), 'sk-deepseek-slow');
    await press(modal.querySelector('button[type="submit"]'));
    await press(slowCancelBtn);
    if (modal.querySelector('h2')?.textContent !== t('settings.modelSettings.customModels'))
      throw new Error('Cancel must remain responsive while catalog discovery is pending');
    client.discoverGptModels = async (credential) => {
      discoverCalls.push(credential);
      return ['gpt-5', 'gpt-5-mini', 'gpt-5-nano'];
    };

    // Clicking a row edits in place within the same dialog, and Cancel returns to the list.
    await press(modal.querySelector('.model-row-edit'));
    if (
      openCustomDialogs().length !== 1 ||
      modal.querySelector('h2')?.textContent !== t('settings.modelSettings.editModel')
    )
      throw new Error('Edit model should open in place without stacking a second dialog');
    const cancelBtn = [...modal.querySelectorAll('.settings-form-actions button')].find(
      (b) => b.textContent === t('desktop.action.cancel'),
    );
    await press(cancelBtn);
    if (modal.querySelector('h2')?.textContent !== t('settings.modelSettings.customModels'))
      throw new Error('Cancel from Edit should return in place to Custom models list');
  } finally {
    await act(async () => root.unmount());
  }

  // 2. Onboarding dialog entry opens directly into Add model with Manage models switch when items exist.
  const onboardingRoot = createRoot(document.querySelector('#root'));
  try {
    let closed = false;
    await act(async () =>
      onboardingRoot.render(
        <ModelSettingsPanel
          dialog={{
            onClose: () => {
              closed = true;
            },
          }}
          protocols={['responses', 'chat-completions']}
          onChanged={noop}
        />,
      ),
    );
    const dialogs = document.querySelectorAll('dialog.setup-custom-model-dialog[open]');
    if (dialogs.length !== 1) throw new Error('Onboarding should open a single dialog');
    const onboardingModal = dialogs[0];
    if (onboardingModal.querySelector('h2')?.textContent !== t('settings.modelSettings.addModel'))
      throw new Error('Onboarding custom models should open directly into Add model');
    const manageBtn = [...onboardingModal.querySelectorAll('.settings-form-actions button')].find(
      (b) => b.textContent === t('settings.modelSettings.manageModels'),
    );
    if (!manageBtn) throw new Error('Expected Manage models switch when models already exist');
    await press(manageBtn);
    if (
      onboardingModal.querySelector('h2')?.textContent !== t('settings.modelSettings.customModels')
    )
      throw new Error('Manage models should switch in place to the configured list');
    if (closed) throw new Error('Switching views in place must not close the dialog');
  } finally {
    await act(async () => onboardingRoot.unmount());
  }
}

window.IS_REACT_ACT_ENVIRONMENT = true;
await verifyModelDialogReturnFocus();
await verifyToastLifetime();
for (const language of ['zh-CN', 'en']) {
  await verifyUnifiedCustomModelFlow(language);
  await verifyTitleModel(language);
  for (const replyAt of ['chat', 'settings', 'after-close']) await verify(language, replyAt);
  await verifyMissingRuntime(language);
}
document.documentElement.dataset.verification = 'passed';
