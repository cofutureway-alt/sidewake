import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { dismiss, useStore } from '../lib/store';
import { Icon } from './icon';
import type { IconName } from './icon';

export function Dialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    const opener = document.activeElement as HTMLElement | null;
    dialog.showModal();
    return () => opener?.focus?.();
  }, []);
  return (
    <dialog
      ref={ref}
      className="dialog glass"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClick={(event) => event.target === ref.current && close()}
    >
      <div className="dialog-body">
        <h2>{title}</h2>
        {children}
      </div>
    </dialog>
  );
}

export function Confirm({
  title,
  text,
  action,
  run,
  close,
}: {
  title: string;
  text: string;
  action: string;
  run: () => Promise<unknown> | void;
  close: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog title={title} close={close}>
      <p>{text}</p>
      <div className="row end">
        <button type="button" className="btn quiet" onClick={close}>
          Cancel
        </button>
        <button
          type="button"
          className="btn main"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await run();
            setBusy(false);
            close();
          }}
        >
          {action}
        </button>
      </div>
    </Dialog>
  );
}

/* A small list of actions that opens from a button. */
export function Menu({
  label,
  icon,
  text,
  align = 'end',
  className = '',
  children,
}: {
  label: string;
  icon?: IconName;
  text?: string;
  align?: 'start' | 'end';
  className?: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      const items = [
        ...(root.current?.querySelectorAll<HTMLElement>('.menu-list button, .menu-list a') ?? []),
      ];
      const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
      if (event.key === 'Escape') {
        setOpen(false);
        root.current?.querySelector('button')?.focus();
      } else if (step && items.length) {
        event.preventDefault();
        const at = items.indexOf(document.activeElement as HTMLElement);
        items[(at + step + items.length) % items.length].focus();
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', key);
    };
  }, [open]);
  /* Keeps the list on the screen: moved sideways, or opened upwards near the bottom. */
  useLayoutEffect(() => {
    const list = root.current?.querySelector<HTMLElement>('.menu-list');
    if (!open || !root.current || !list) return;
    const box = root.current.getBoundingClientRect();
    const page = document.documentElement;
    const left = align === 'start' ? box.left : box.right - list.offsetWidth;
    const over = Math.max(0, left + list.offsetWidth + 12 - page.clientWidth);
    list.style.translate = `${Math.max(12 - left, 0) - over}px`;
    const bottom = document.querySelector('.tabs')?.getBoundingClientRect().top ?? 0;
    const floor = bottom > box.bottom ? Math.min(bottom, page.clientHeight) : page.clientHeight;
    const up = box.bottom + list.offsetHeight + 16 > floor && box.top > list.offsetHeight + 16;
    list.toggleAttribute('data-up', up);
  }, [open, align]);
  return (
    <div ref={root} className={`menu ${open ? 'is-open' : ''} from-${align} ${className}`}>
      <button
        type="button"
        className={text ? 'pill glass' : 'square glass'}
        aria-expanded={open}
        aria-label={text ? undefined : label}
        onClick={() => setOpen(!open)}
      >
        {icon && <Icon name={icon} />}
        {text && <span>{text}</span>}
        {text && <Icon name="down" />}
      </button>
      <div className="menu-list glass floating" role="group" aria-label={label} inert={!open}>
        {children(() => setOpen(false))}
      </div>
    </div>
  );
}

export function Toasts() {
  const toasts = useStore((value) => value.toasts);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((item) => (
        <div key={item.id} className={`toast glass floating ${item.tone}`}>
          <span>{item.text}</span>
          <button type="button" aria-label="Dismiss" onClick={() => dismiss(item.id)}>
            <Icon name="close" size={18} />
          </button>
        </div>
      ))}
    </div>
  );
}
