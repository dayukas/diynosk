import { useEffect } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not(:disabled)',
  'input:not(:disabled)',
  'select:not(:disabled)',
  'textarea:not(:disabled)',
  '[tabindex="0"]:not([aria-disabled="true"])',
].join(', ');

function isElementVisible(el: HTMLElement): boolean {
  if (el.getAttribute('aria-hidden') === 'true') return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || style.pointerEvents === 'none') {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width >= 4 && rect.height >= 4;
}

function getActiveScopeRoot(): HTMLElement {
  const modals = Array.from(document.querySelectorAll<HTMLElement>('[aria-modal="true"]')).filter(isElementVisible);
  if (modals.length > 0) {
    return modals[modals.length - 1];
  }
  const listboxes = Array.from(document.querySelectorAll<HTMLElement>('[role="listbox"]')).filter(isElementVisible);
  if (listboxes.length > 0) {
    return listboxes[listboxes.length - 1];
  }
  return document.body;
}

function getFocusableCandidates(scopeRoot: HTMLElement, activeEl: HTMLElement | null): HTMLElement[] {
  const activeCard = activeEl?.closest<HTMLElement>('[data-spatial-card="true"]') ?? null;

  return Array.from(scopeRoot.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el === activeEl) return false;
    if (!isElementVisible(el)) return false;

    // Skip nested quick-action buttons inside a focused poster card so D-pad glides cleanly between cards
    if (
      activeCard &&
      activeEl === activeCard &&
      el.hasAttribute('data-card-action') &&
      activeCard.contains(el)
    ) {
      return false;
    }

    // If navigating across cards from outside, land on the card itself rather than its corner button
    if (el.hasAttribute('data-card-action')) {
      const parentCard = el.closest<HTMLElement>('[data-spatial-card="true"]');
      if (parentCard && parentCard !== activeCard) {
        return false;
      }
    }

    return true;
  });
}

type Direction = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight';

function findBestCandidate(
  current: HTMLElement,
  candidates: HTMLElement[],
  dir: Direction
): HTMLElement | null {
  const r = current.getBoundingClientRect();
  const rx = r.left + r.width / 2;
  const ry = r.top + r.height / 2;

  let bestAligned: { el: HTMLElement; score: number } | null = null;
  let bestFallback: { el: HTMLElement; score: number } | null = null;

  for (const cand of candidates) {
    const c = cand.getBoundingClientRect();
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

export function useSpatialNavigation(onBackNavigate?: () => boolean) {
  useEffect(() => {
    const root = document.documentElement;
    if (!root.getAttribute('data-input-mode')) {
      root.setAttribute('data-input-mode', 'pointer');
    }

    const markPointer = () => {
      root.setAttribute('data-input-mode', 'pointer');
    };

    const onFocusIn = (e: FocusEvent) => {
      if (root.getAttribute('data-input-mode') !== 'keyboard') return;
      const target = e.target as HTMLElement | null;
      if (!target || typeof target.scrollIntoView !== 'function') return;
      if (target === document.body || target === document.documentElement) return;
      requestAnimationFrame(() => {
        target.scrollIntoView({
          behavior: 'smooth',
          block: 'nearest',
          inline: 'nearest',
        });
      });
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key;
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
        key === 'XF86Back';

      if (isNavKey) {
        root.setAttribute('data-input-mode', 'keyboard');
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

      // Preserve native caret/number/dropdown behavior inside form controls
      if (activeEl instanceof HTMLTextAreaElement) return;
      if (activeEl instanceof HTMLSelectElement && (key === 'ArrowUp' || key === 'ArrowDown')) return;
      if (activeEl instanceof HTMLInputElement) {
        const t = activeEl.type;
        if (t === 'number' && (key === 'ArrowUp' || key === 'ArrowDown')) return;
        if ((key === 'ArrowLeft' || key === 'ArrowRight') && t !== 'checkbox' && t !== 'radio') {
          const val = activeEl.value || '';
          const start = activeEl.selectionStart ?? 0;
          const end = activeEl.selectionEnd ?? 0;
          if (key === 'ArrowLeft' && start > 0) return;
          if (key === 'ArrowRight' && end < val.length) return;
        }
      }

      const scopeRoot = getActiveScopeRoot();

      // If focus isn't inside an active control yet, focus the primary anchor in the current view
      if (!activeEl || activeEl === document.body || activeEl === document.documentElement || !scopeRoot.contains(activeEl)) {
        const initial =
          scopeRoot.querySelector<HTMLElement>('[data-tv-initial="true"]') ||
          scopeRoot.querySelector<HTMLElement>('[aria-current="page"]') ||
          getFocusableCandidates(scopeRoot, null)[0];
        if (initial) {
          e.preventDefault();
          initial.focus();
        }
        return;
      }

      const candidates = getFocusableCandidates(scopeRoot, activeEl);
      if (candidates.length === 0) return;

      const nextEl = findBestCandidate(activeEl, candidates, key);
      if (nextEl) {
        e.preventDefault();
        nextEl.focus();
      }
    };

    window.addEventListener('pointerdown', markPointer, { passive: true });
    window.addEventListener('mousedown', markPointer, { passive: true });
    window.addEventListener('touchstart', markPointer, { passive: true });
    document.addEventListener('focusin', onFocusIn);
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.removeEventListener('pointerdown', markPointer);
      window.removeEventListener('mousedown', markPointer);
      window.removeEventListener('touchstart', markPointer);
      document.removeEventListener('focusin', onFocusIn);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onBackNavigate]);
}
