/* Seven marks for the seven days a signature lasts. */
export function Week({ days, expired }: { days: number; expired: boolean }) {
  const left = expired ? 0 : Math.min(7, Math.max(days, 1));
  return (
    <span className={`week ${left <= 2 ? 'is-low' : ''}`} aria-hidden="true">
      {Array.from({ length: 7 }, (_, index) => (
        <i key={index} className={index < left ? 'lit' : ''} />
      ))}
    </span>
  );
}
