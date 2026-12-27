import { useSyncExternalStore } from 'react';
import type { AnchorHTMLAttributes, MouseEvent } from 'react';
import { flushSync } from 'react-dom';

const listeners = new Set<() => void>();
const calm = matchMedia('(prefers-reduced-motion: reduce)');
let current = location.pathname;

function commit() {
  current = location.pathname;
  listeners.forEach((listener) => listener());
}

/* Swaps the page inside a view transition, so the old page blurs away, the new
   one comes into focus and a shared icon travels between the two. */
function swap(update: () => void) {
  if (!document.startViewTransition || calm.matches || document.hidden) return update();
  document.startViewTransition(() => flushSync(update));
}

export function navigate(to: string, { replace = false } = {}) {
  if (to === location.pathname + location.search) return;
  history[replace ? 'replaceState' : 'pushState'](null, '', to);
  swap(() => {
    commit();
    scrollTo(0, 0);
  });
}

addEventListener('popstate', () => swap(commit));

export function usePath() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );
}

export function Link({ to, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }) {
  function follow(event: MouseEvent<HTMLAnchorElement>) {
    rest.onClick?.(event);
    if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey)
      return;
    event.preventDefault();
    navigate(to);
  }
  return <a {...rest} href={to} onClick={follow} />;
}

/* Matches "/apps/:id" and returns its parameters, or null. */
export function match(pattern: string, path: string) {
  const names = pattern.split('/');
  const parts = path.replace(/(.)\/$/, '$1').split('/');
  if (names.length !== parts.length) return null;
  const params: Record<string, string> = {};
  for (const [index, name] of names.entries()) {
    if (name.startsWith(':')) params[name.slice(1)] = decodeURIComponent(parts[index]);
    else if (name !== parts[index]) return null;
  }
  return params;
}
