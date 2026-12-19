// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import { t } from './i18n';

/**
 * Asks for one line of text in a dialog drawn by the page, instead of the browser's
 * window.prompt. The browser prompt can be blocked ("prevent more dialogs") and many
 * webviews ignore it, which made the text tools draw nothing. Resolves with the typed
 * text, or null when the user cancels.
 */
export function askText(message: string, initial = ''): Promise<string | null> {
  if (document.querySelector('#prompt-modal')) return Promise.resolve(null);

  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  const modal = document.createElement('div');
  modal.id = 'prompt-modal';

  const backdrop = document.createElement('div');
  backdrop.className = 'confirm-backdrop';

  const box = document.createElement('div');
  box.className = 'confirm-box';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-labelledby', 'prompt-title');

  const label = document.createElement('p');
  label.id = 'prompt-title';
  label.textContent = message;

  const input = document.createElement('input');
  input.type = 'text';
  input.id = 'prompt-input';
  input.className = 'prompt-input';
  input.maxLength = 200;
  input.autocomplete = 'off';
  input.setAttribute('autocapitalize', 'off');
  input.setAttribute('spellcheck', 'false');
  input.setAttribute('aria-labelledby', 'prompt-title');
  input.value = initial;

  const actions = document.createElement('div');
  actions.className = 'confirm-actions';

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.textContent = t('confirm.cancel');

  const okBtn = document.createElement('button');
  okBtn.type = 'button';
  okBtn.id = 'prompt-ok';
  okBtn.textContent = t('fib.ok');

  actions.append(cancelBtn, okBtn);
  box.append(label, input, actions);
  modal.append(backdrop, box);
  document.body.append(modal);

  input.focus();
  input.select();

  return new Promise((resolve) => {
    const finish = (value: string | null): void => {
      modal.removeEventListener('click', onClick);
      document.removeEventListener('keydown', onKey, true);
      modal.remove();
      if (previous && previous.isConnected) previous.focus();
      resolve(value);
    };
    const onClick = (ev: MouseEvent): void => {
      const target = ev.target as HTMLElement;
      if (target === okBtn) finish(input.value);
      else if (target === cancelBtn || target === backdrop) finish(null);
    };
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        finish(null);
      } else if (ev.key === 'Enter' && !ev.isComposing && ev.target === input) {
        ev.preventDefault();
        ev.stopPropagation();
        finish(input.value);
      }
    };
    modal.addEventListener('click', onClick);
    document.addEventListener('keydown', onKey, true);
  });
}
