import type { ReactNode } from 'react';

/* An iPhone outline. `focus` brings it from blurred to sharp during setup. */
export function PhoneFrame({ focus = 1, children }: { focus?: number; children?: ReactNode }) {
  return (
    <div
      className="phone-frame"
      style={{ filter: focus < 1 ? `blur(${(1 - focus) * 26}px)` : undefined }}
    >
      <span className="phone-island" aria-hidden="true" />
      <div className="phone-screen">{children}</div>
      <span className="phone-home" aria-hidden="true" />
    </div>
  );
}
