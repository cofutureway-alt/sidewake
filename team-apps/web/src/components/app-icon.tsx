import type { CSSProperties } from 'react';

type Props = {
  name: string;
  src: string | null;
  size: number | string;
  /* 0 is fully out of focus, 1 is sharp. */
  focus?: number;
  /* Set on the one icon that should travel to the next page. */
  morph?: boolean;
  className?: string;
};

export function AppIcon({ name, src, size, focus = 1, morph, className = '' }: Props) {
  const style = {
    '--icon': typeof size === 'number' ? `${size}px` : size,
    '--soft': 1 - focus,
    viewTransitionName: morph ? 'app-icon' : undefined,
  } as CSSProperties;
  return (
    <span className={`app-icon ${focus < 1 ? 'is-soft' : ''} ${className}`} style={style}>
      {src ? (
        <img src={src} alt="" draggable={false} />
      ) : (
        <b aria-hidden="true">{name.trim().charAt(0).toUpperCase()}</b>
      )}
    </span>
  );
}
