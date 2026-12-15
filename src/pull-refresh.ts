// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/**
 * Pull to refresh on touch screens (Xaman xApp and mobile browser).
 * A finger that starts at the top of the scrolling area and moves clearly down past the threshold
 * refreshes the data, without reloading the page. Desktop (mouse) is unaffected.
 */

export const PULL_THRESHOLD = 70;
/** Finger travel is damped so the indicator follows with resistance. */
export const PULL_RESISTANCE = 0.5;
const DECIDE_PX = 10;
const MAX_INDICATOR = 96;

export interface PullStart {
  /** scrollTop of the element that scrolls under the finger. */
  scrollTop: number;
  /** The touch began on an input, textarea, select or other editable field. */
  startedInField: boolean;
  /** A field currently has keyboard focus. */
  fieldFocused: boolean;
  /** The touch began on the chart (its canvas or overlays). */
  inChart: boolean;
  /** A modal, sheet or popup is open. */
  overlayOpen: boolean;
  /** A refresh is already running. */
  busy: boolean;
  /** The current view does not allow pull to refresh. */
  viewOff?: boolean;
}

/** Why a pull may not start, or null when it may. */
export function pullBlocked(s: PullStart): string | null {
  if (s.viewOff) return 'view';
  if (s.busy) return 'busy';
  if (s.scrollTop > 0) return 'scrolled';
  if (s.startedInField || s.fieldFocused) return 'field';
  if (s.inChart) return 'chart';
  if (s.overlayOpen) return 'overlay';
  return null;
}

export type PullPhase = 'idle' | 'pending' | 'pulling' | 'cancelled';

/** Tracks one touch gesture. Pure: no DOM. */
export class PullGesture {
  phase: PullPhase = 'idle';
  startX = 0;
  startY = 0;
  /** Damped distance the indicator is pulled down. */
  pull = 0;

  begin(x: number, y: number, blocked: boolean): void {
    this.startX = x;
    this.startY = y;
    this.pull = 0;
    this.phase = blocked ? 'cancelled' : 'pending';
  }

  /** Feed a move. Returns the damped pull while the gesture is a downward pull, else 0. */
  move(x: number, y: number, scrollTop: number): number {
    if (this.phase === 'idle' || this.phase === 'cancelled') return 0;
    const dx = x - this.startX;
    const dy = y - this.startY;
    if (this.phase === 'pending') {
      if (Math.abs(dx) < DECIDE_PX && Math.abs(dy) < DECIDE_PX) return 0;
      // Sideways swipes, upward moves and any scroll away from the top are left to the page.
      if (dy <= 0 || Math.abs(dx) > dy * 0.8 || scrollTop > 0) {
        this.phase = 'cancelled';
        return 0;
      }
      this.phase = 'pulling';
    }
    if (dy <= 0 || scrollTop > 0) {
      this.pull = 0;
      if (scrollTop > 0) this.phase = 'cancelled';
      return 0;
    }
    this.pull = Math.min(MAX_INDICATOR, dy * PULL_RESISTANCE);
    return this.pull;
  }

  get armed(): boolean {
    return this.phase === 'pulling' && this.pull >= PULL_THRESHOLD * PULL_RESISTANCE;
  }

  /** Ends the gesture. True when it was a pull past the threshold. */
  end(): boolean {
    const fire = this.armed;
    this.phase = 'idle';
    this.pull = 0;
    return fire;
  }

  cancel(): void {
    this.phase = 'idle';
    this.pull = 0;
  }
}

const FIELD_SELECTOR = 'input, textarea, select, [contenteditable="true"], [contenteditable=""]';
const CHART_SELECTOR = 'canvas, #chart, #charts, .chart, .chart-wrap, .chart-pane, #draw-overlay, #vp-overlay, .tv-lightweight-charts';
const OVERLAY_SELECTOR = '#xaman-sign, #confirm-modal, #legal-overlay, #settings-menu, #more-pop, #symbol-search, #sym-modal, [role="dialog"]';

function isVisible(el: Element): boolean {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
}

function overlayOpen(): boolean {
  return Array.from(document.querySelectorAll(OVERLAY_SELECTOR)).some((el) => !(el as HTMLElement).hidden && isVisible(el) && !el.closest('[hidden]'));
}

function scrollableFrom(target: Element): HTMLElement | null {
  let el: Element | null = target;
  while (el && el !== document.body && el !== document.documentElement) {
    if (el instanceof HTMLElement) {
      const oy = getComputedStyle(el).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight + 1) return el;
    }
    el = el.parentElement;
  }
  return (document.scrollingElement as HTMLElement | null) ?? null;
}

export interface PullRefreshOptions {
  /** Refresh the data. Resolves when done. */
  refresh: () => Promise<void>;
  /** False on views where the gesture is off: no indicator, nothing happens. */
  enabled?: () => boolean;
}

export function installPullRefresh(opts: PullRefreshOptions): void {
  if (typeof window === 'undefined' || !('ontouchstart' in window)) return;
  if (!window.matchMedia?.('(pointer: coarse)').matches) return;

  const gesture = new PullGesture();
  let scroller: HTMLElement | null = null;
  let busy = false;
  let tracking = false;

  const indicator = document.createElement('div');
  indicator.className = 'ptr-indicator';
  indicator.setAttribute('aria-hidden', 'true');
  indicator.innerHTML = '<span class="ptr-ring"></span>';
  document.body.append(indicator);

  const place = (pull: number, top: number): void => {
    indicator.style.transform = `translate(-50%, ${Math.round(top + pull - 44)}px)`;
    indicator.style.opacity = pull > 4 ? '1' : '0';
    indicator.classList.toggle('is-armed', gesture.armed);
    indicator.style.setProperty('--ptr-turn', `${Math.round(pull * 4)}deg`);
  };
  const hide = (): void => {
    indicator.classList.remove('is-refreshing');
    indicator.style.opacity = '0';
  };
  const topOf = (): number => {
    if (!scroller) return 0;
    const r = scroller.getBoundingClientRect();
    return Math.max(0, r.top);
  };

  document.addEventListener(
    'touchstart',
    (ev) => {
      tracking = false;
      if (ev.touches.length !== 1) return;
      const target = ev.target instanceof Element ? ev.target : null;
      if (!target) return;
      const touch = ev.touches[0]!;
      scroller = scrollableFrom(target);
      const active = document.activeElement;
      const blocked = pullBlocked({
        scrollTop: scroller?.scrollTop ?? window.scrollY,
        startedInField: !!target.closest(FIELD_SELECTOR),
        fieldFocused: active instanceof HTMLElement && !!active.closest(FIELD_SELECTOR),
        inChart: !!target.closest(CHART_SELECTOR),
        overlayOpen: overlayOpen(),
        busy,
        viewOff: opts.enabled ? !opts.enabled() : false,
      });
      gesture.begin(touch.clientX, touch.clientY, blocked !== null);
      tracking = blocked === null;
    },
    { passive: true, capture: true },
  );

  document.addEventListener(
    'touchmove',
    (ev) => {
      if (!tracking || ev.touches.length !== 1) return;
      const touch = ev.touches[0]!;
      const pull = gesture.move(touch.clientX, touch.clientY, scroller?.scrollTop ?? window.scrollY);
      if (gesture.phase !== 'pulling') {
        if (gesture.phase === 'cancelled') tracking = false;
        return;
      }
      // Ours: stop the page from scrolling or bouncing while the finger pulls down.
      if (ev.cancelable) ev.preventDefault();
      place(pull, topOf());
    },
    { passive: false, capture: true },
  );

  const finish = (): void => {
    if (!tracking) {
      gesture.cancel();
      return;
    }
    tracking = false;
    if (!gesture.end()) {
      hide();
      return;
    }
    busy = true;
    const top = topOf();
    indicator.classList.add('is-armed', 'is-refreshing');
    indicator.style.opacity = '1';
    indicator.style.transform = `translate(-50%, ${Math.round(top + 8)}px)`;
    const started = Date.now();
    void Promise.resolve()
      .then(() => opts.refresh())
      .catch(() => undefined)
      .then(async () => {
        const left = 600 - (Date.now() - started);
        if (left > 0) await new Promise((r) => setTimeout(r, left));
        busy = false;
        hide();
      });
  };
  document.addEventListener('touchend', finish, { passive: true, capture: true });
  document.addEventListener(
    'touchcancel',
    () => {
      tracking = false;
      gesture.cancel();
      if (!busy) hide();
    },
    { passive: true, capture: true },
  );
}
