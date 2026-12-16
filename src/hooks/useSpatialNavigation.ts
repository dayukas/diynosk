import { useEffect } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not(:disabled)',
  'input:not(:disabled)',
  'select:not(:disabled)',
  'textarea:not(:disabled)',
  '[tabindex="0"]:not([aria-disabled="true"])',
].join(', ');

interface FocusCandidate {
  el: HTMLElement;
  rect: DOMRect;
}

function getVisibleRect(el: HTMLElement): DOMRect | null {
  if (el.getAttribute('aria-hidden') === 'true') return null;
  if (el.closest('[aria-hidden="true"], [inert], [data-tv-inert="true"]')) return null;
  // Cheap geometry check first: display:none or unmounted elements have 0x0 rect without calling getComputedStyle
  const rect = el.getBoundingClientRect();
  if (rect.width < 4 || rect.height < 4) return null;
  // Skip elements explicitly hidden via visibility, opacity, or pointer-events
  const style = window.getComputedStyle(el);
  if (style.visibility === 'hidden' || style.pointerEvents === 'none' || style.opacity === '0') {
    return null;
  }
  return rect;
}

function isElementVisibleQuick(el: HTMLElement): boolean {
  if (el.getAttribute('aria-hidden') === 'true') return false;
  if (el.closest('[aria-hidden="true"], [inert], [data-tv-inert="true"]')) return false;
  const rect = el.getBoundingClientRect();
  return rect.width >= 4 && rect.height >= 4;
}

function getActiveScopeRoot(): HTMLElement {
  const modals = Array.from(document.querySelectorAll<HTMLElement>('[aria-modal="true"]')).filter(isElementVisibleQuick);
  if (modals.length > 0) {
    return modals[modals.length - 1];
  }
  const listboxes = Array.from(document.querySelectorAll<HTMLElement>('[role="listbox"]')).filter(isElementVisibleQuick);
  if (listboxes.length > 0) {
    return listboxes[listboxes.length - 1];
  }
  return document.body;
}

function getFocusableCandidates(scopeRoot: HTMLElement, activeEl: HTMLElement | null): FocusCandidate[] {
  const activeCard = activeEl?.closest<HTMLElement>('[data-spatial-card="true"]') ?? null;
  const nodes = scopeRoot.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
  const candidates: FocusCandidate[] = [];

  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    if (el === activeEl) continue;

    // Skip nested quick-action buttons inside a focused poster card so D-pad glides cleanly between cards
    if (
      activeCard &&
      activeEl === activeCard &&
      el.hasAttribute('data-card-action') &&
      activeCard.contains(el)
    ) {
      continue;
    }

    // If navigating across cards from outside, land on the card itself rather than its corner button
    if (el.hasAttribute('data-card-action')) {
      const parentCard = el.closest<HTMLElement>('[data-spatial-card="true"]');
      if (parentCard && parentCard !== activeCard) {
        continue;
      }
    }

    const rect = getVisibleRect(el);
    if (!rect) continue;

    candidates.push({ el, rect });
  }

  return candidates;
}

export type InputMode = 'pointer' | 'keyboard';
export type Direction = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight';

export interface FocusSnapshot {
  activeElement: HTMLElement | null;
  activeCard: HTMLElement | null;
  inputMode: InputMode;
}

export class FocusManager {
  private activeElement: HTMLElement | null = null;
  private activeCard: HTMLElement | null = null;
  private inputMode: InputMode = 'pointer';
  private lastArrowAt = 0;
  private scrollRaf = 0;
  private listeners = new Set<(snapshot: FocusSnapshot) => void>();

  public getState(): FocusSnapshot {
    return {
      activeElement: this.activeElement,
      activeCard: this.activeCard,
      inputMode: this.inputMode,
    };
  }

  public getInputMode(): InputMode {
    return this.inputMode;
  }

  public getFocusedCard(): HTMLElement | null {
    return this.activeCard;
  }

  public getFocusedElement(): HTMLElement | null {
    return this.activeElement;
  }

  public subscribe(listener: (snapshot: FocusSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    const snapshot = this.getState();
    this.listeners.forEach((listener) => {
      try {
        listener(snapshot);
      } catch {
        // Ignore subscriber errors so focus tracking never stalls navigation
      }
    });
  }

  public setInputMode(mode: InputMode): void {
    const root = typeof document !== 'undefined' ? document.documentElement : null;
    if (root && root.getAttribute('data-input-mode') !== mode) {
      root.setAttribute('data-input-mode', mode);
    }

    if (this.inputMode === mode) return;
    this.inputMode = mode;

    if (mode === 'pointer') {
      this.clearHighlight();
      return;
    }

    if (typeof document !== 'undefined') {
      const current = document.activeElement;
      if (
        current instanceof HTMLElement &&
        current !== document.body &&
        current !== document.documentElement
      ) {
        this.syncFocus(current, { scroll: false });
        return;
      }
    }

    this.notify();
  }

  public clearHighlight(): void {
    if (this.activeElement) {
      this.activeElement.removeAttribute('data-tv-focused');
    }
    if (this.activeCard) {
      this.activeCard.removeAttribute('data-tv-focused');
    }
    const hadActive = this.activeElement !== null || this.activeCard !== null;
    this.activeElement = null;
    this.activeCard = null;
    if (hadActive) {
      this.notify();
    }
  }

  public syncFocus(target: HTMLElement | null, options?: { scroll?: boolean }): void {
    if (
      !target ||
      !target.isConnected ||
      target === document.body ||
      target === document.documentElement
    ) {
      this.clearHighlight();
      return;
    }

    const nextCard = target.closest<HTMLElement>('[data-spatial-card="true"]');

    if (this.activeElement && this.activeElement !== target) {
      this.activeElement.removeAttribute('data-tv-focused');
    }
    if (this.activeCard && this.activeCard !== nextCard) {
      this.activeCard.removeAttribute('data-tv-focused');
    }

    this.activeElement = target;
    this.activeCard = nextCard;

    if (this.inputMode === 'keyboard') {
      if (nextCard) {
        if (target === nextCard) {
          nextCard.setAttribute('data-tv-focused', 'true');
        } else {
          nextCard.removeAttribute('data-tv-focused');
          target.setAttribute('data-tv-focused', 'true');
        }
      } else {
        target.setAttribute('data-tv-focused', 'true');
      }

      if (options?.scroll !== false && typeof target.scrollIntoView === 'function') {
        this.scheduleScrollIntoView(target);
      }
    } else {
      target.removeAttribute('data-tv-focused');
      if (nextCard) {
        nextCard.removeAttribute('data-tv-focused');
      }
    }

    this.notify();
  }

  private scheduleScrollIntoView(target: HTMLElement): void {
    if (this.scrollRaf) {
      window.cancelAnimationFrame(this.scrollRaf);
      this.scrollRaf = 0;
    }

    const inHorizontalRail = Boolean(target.closest('[data-tv-rail="true"]'));
    const rapidNav = performance.now() - this.lastArrowAt < 200;

    this.scrollRaf = window.requestAnimationFrame(() => {
      this.scrollRaf = 0;
      if (!target.isConnected) return;
      target.scrollIntoView({
        behavior: rapidNav || inHorizontalRail ? 'auto' : 'smooth',
        block: 'nearest',
        inline: inHorizontalRail ? 'center' : 'nearest',
      });
    });
  }

  public focusElement(target: HTMLElement, options?: { scroll?: boolean }): boolean {
    if (!target || !target.isConnected) return false;
    this.setInputMode('keyboard');
    target.focus({ preventScroll: true });
    this.syncFocus(target, options);
    return true;
  }

  public focusInitialInScope(scopeRoot: HTMLElement = getActiveScopeRoot()): boolean {
    const initialMarker = scopeRoot.querySelector<HTMLElement>('[data-tv-initial="true"]');
    const currentPageMarker = scopeRoot.querySelector<HTMLElement>('[aria-current="page"]');
    const firstCard = scopeRoot.querySelector<HTMLElement>('[data-spatial-card="true"]');

    let initial: HTMLElement | null = null;
    if (initialMarker && isElementVisibleQuick(initialMarker)) {
      initial = initialMarker;
    } else if (currentPageMarker && isElementVisibleQuick(currentPageMarker)) {
      initial = currentPageMarker;
    } else if (firstCard && isElementVisibleQuick(firstCard)) {
      initial = firstCard;
    } else {
      initial = getFocusableCandidates(scopeRoot, null)[0]?.el ?? null;
    }

    if (!initial) return false;
    return this.focusElement(initial);
  }

  public navigate(direction: Direction): boolean {
    this.lastArrowAt = performance.now();
    const scopeRoot = getActiveScopeRoot();
    const docActive = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    let current = docActive;

    if (
      !current ||
      current === document.body ||
      current === document.documentElement ||
      !scopeRoot.contains(current)
    ) {
      if (
        this.activeElement &&
        this.activeElement.isConnected &&
        scopeRoot.contains(this.activeElement) &&
        isElementVisibleQuick(this.activeElement)
      ) {
        this.focusElement(this.activeElement);
        current = this.activeElement;
      } else {
        return this.focusInitialInScope(scopeRoot);
      }
    }

    const candidates = getFocusableCandidates(scopeRoot, current);
    if (candidates.length === 0) return false;

    const nextEl = findBestCandidate(current, candidates, direction);
    if (!nextEl) return false;

    return this.focusElement(nextEl);
  }

  public reset(): void {
    if (this.scrollRaf && typeof window !== 'undefined') {
      window.cancelAnimationFrame(this.scrollRaf);
      this.scrollRaf = 0;
    }
    this.clearHighlight();
  }
}

export const focusManager = new FocusManager();

function findBestCandidate(
  current: HTMLElement,
  candidates: FocusCandidate[],
  dir: Direction
): HTMLElement | null {
  const r = current.getBoundingClientRect();
  const rx = r.left + r.width / 2;
  const ry = r.top + r.height / 2;
  const isHorizontal = dir === 'ArrowLeft' || dir === 'ArrowRight';

  let bestAligned: { el: HTMLElement; score: number } | null = null;
  let bestFallback: { el: HTMLElement; score: number } | null = null;

  for (let i = 0; i < candidates.length; i++) {
    const { el: cand, rect: c } = candidates[i];
    const cx = c.left + c.width / 2;
    const cy = c.top + c.height / 2;

    const dx = cx - rx;
    const dy = cy - ry;

    let valid = false;
    let primaryDist = 0;
    let orthoDist = 0;
    let overlapsOrtho = false;

    if (dir === 'ArrowRight') {
      valid = dx > 4 && c.left >= r.left + Math.min(r.width * 0.25, 16);
      primaryDist = Math.max(0, c.left - r.right) + Math.abs(dx) * 0.35;
      orthoDist = Math.abs(dy);
      overlapsOrtho = Math.min(r.bottom, c.bottom) - Math.max(r.top, c.top) > 6;
    } else if (dir === 'ArrowLeft') {
      valid = dx < -4 && c.right <= r.right - Math.min(r.width * 0.25, 16);
      primaryDist = Math.max(0, r.left - c.right) + Math.abs(dx) * 0.35;
      orthoDist = Math.abs(dy);
      overlapsOrtho = Math.min(r.bottom, c.bottom) - Math.max(r.top, c.top) > 6;
    } else if (dir === 'ArrowDown') {
      valid = dy > 4 && c.top >= r.top + Math.min(r.height * 0.25, 16);
      primaryDist = Math.max(0, c.top - r.bottom) + Math.abs(dy) * 0.35;
      orthoDist = Math.abs(dx);
      overlapsOrtho = Math.min(r.right, c.right) - Math.max(r.left, c.left) > 6;
    } else {
      valid = dy < -4 && c.bottom <= r.bottom - Math.min(r.height * 0.25, 16);
      primaryDist = Math.max(0, r.top - c.bottom) + Math.abs(dy) * 0.35;
      orthoDist = Math.abs(dx);
      overlapsOrtho = Math.min(r.right, c.right) - Math.max(r.left, c.left) > 6;
    }

    if (!valid) continue;

    if (isHorizontal && !overlapsOrtho && Math.abs(dy) > Math.max(r.height, c.height) * 0.72) {
      continue;
    }

    const score = primaryDist + orthoDist * (overlapsOrtho ? 1.25 : 3.2);
    if (overlapsOrtho) {
      if (!bestAligned || score < bestAligned.score) {
        bestAligned = { el: cand, score };
      }
    } else if (!bestFallback || score < bestFallback.score) {
      bestFallback = { el: cand, score };
    }
  }

  return bestAligned?.el || bestFallback?.el || null;
}

export function useSpatialNavigation(
  onBackNavigate?: () => boolean,
  onTvRemoteActivate?: () => void
) {
  useEffect(() => {
    const root = document.documentElement;
    const initialMode: InputMode =
      root.getAttribute('data-input-mode') === 'keyboard' ? 'keyboard' : 'pointer';
    focusManager.setInputMode(initialMode);

    const markPointer = () => {
      focusManager.setInputMode('pointer');
    };

    const onFocusIn = (e: FocusEvent) => {
      if (focusManager.getInputMode() !== 'keyboard') return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      focusManager.syncFocus(target);
    };

    const onFocusOut = (e: FocusEvent) => {
      if (!e.relatedTarget) {
        focusManager.clearHighlight();
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key;
      if (
        key === 'ChannelUp' ||
        key === 'ChannelDown' ||
        key === 'ColorF0Red' ||
        key === 'Guide'
      ) {
        focusManager.setInputMode('keyboard');
        onTvRemoteActivate?.();
        return;
      }

      const isNavKey =
        key === 'ArrowUp' ||
        key === 'ArrowDown' ||
        key === 'ArrowLeft' ||
        key === 'ArrowRight' ||
        key === 'Tab' ||
        key === 'Enter' ||
        key === 'Escape' ||
        key === 'Backspace' ||
        key === 'BrowserBack' ||
        key === 'GoBack' ||
        key === 'XF86Back' ||
        key === 'MediaPlayPause' ||
        key === 'MediaPlay' ||
        key === 'MediaPause' ||
        key === 'MediaFastForward' ||
        key === 'MediaRewind';

      if (isNavKey) {
        focusManager.setInputMode('keyboard');
      }

      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;

      const activeEl = document.activeElement as HTMLElement | null;
      const inEditable =
        activeEl instanceof HTMLInputElement ||
        activeEl instanceof HTMLTextAreaElement ||
        activeEl instanceof HTMLSelectElement ||
        Boolean(activeEl?.isContentEditable);

      // Remote / keyboard Back handling (Escape, Backspace outside text fields, Android TV BrowserBack)
      if (
        key === 'BrowserBack' ||
        key === 'GoBack' ||
        key === 'XF86Back' ||
        key === 'Escape' ||
        (key === 'Backspace' && !inEditable)
      ) {
        if (onBackNavigate?.()) {
          e.preventDefault();
        }
        return;
      }

      if (key !== 'ArrowUp' && key !== 'ArrowDown' && key !== 'ArrowLeft' && key !== 'ArrowRight') {
        return;
      }

      // Preserve left/right scrubbing when user is focused directly on a video timeline slider or player surface
      if (
        (activeEl?.getAttribute('role') === 'slider' ||
          activeEl?.hasAttribute('data-player-surface')) &&
        (key === 'ArrowLeft' || key === 'ArrowRight')
      ) {
        return;
      }

      // Preserve native caret/number/range/dropdown behavior inside form controls
      if (activeEl instanceof HTMLTextAreaElement) return;
      if (activeEl instanceof HTMLSelectElement && (key === 'ArrowUp' || key === 'ArrowDown')) return;
      if (activeEl instanceof HTMLInputElement) {
        const t = activeEl.type;
        if (t === 'number' && (key === 'ArrowUp' || key === 'ArrowDown')) return;
        if (t === 'range' && (key === 'ArrowLeft' || key === 'ArrowRight')) return;
        if ((key === 'ArrowLeft' || key === 'ArrowRight') && t !== 'checkbox' && t !== 'radio' && t !== 'range') {
          const val = activeEl.value || '';
          const start = activeEl.selectionStart ?? 0;
          const end = activeEl.selectionEnd ?? 0;
          if (key === 'ArrowLeft' && start > 0) return;
          if (key === 'ArrowRight' && end < val.length) return;
        }
      }

      if (focusManager.navigate(key)) {
        e.preventDefault();
      }
    };

    window.addEventListener('pointerdown', markPointer, { passive: true });
    window.addEventListener('mousedown', markPointer, { passive: true });
    window.addEventListener('touchstart', markPointer, { passive: true });
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.removeEventListener('pointerdown', markPointer);
      window.removeEventListener('mousedown', markPointer);
      window.removeEventListener('touchstart', markPointer);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      window.removeEventListener('keydown', onKeyDown);
      focusManager.reset();
    };
  }, [onBackNavigate, onTvRemoteActivate]);
}
