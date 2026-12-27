const day = 86_400_000;

const format = (options: Intl.DateTimeFormatOptions) => {
  const formatter = new Intl.DateTimeFormat('en-GB', options);
  return (value: string | number | Date) => formatter.format(new Date(value));
};

export const weekday = format({ weekday: 'long' });
export const shortWeekday = format({ weekday: 'short' });
export const dayMonth = format({ day: 'numeric', month: 'long' });
export const shortDate = format({ day: 'numeric', month: 'short', year: 'numeric' });
export const clock = format({ hour: '2-digit', minute: '2-digit' });

const midnight = (value: number) => new Date(value).setHours(0, 0, 0, 0);

/* Calendar days from today: 0 is today, 1 is tomorrow, negative is past. */
export function daysUntil(value: string, now = Date.now()) {
  return Math.round((midnight(Date.parse(value)) - midnight(now)) / day);
}

export const hasPassed = (value: string, now = Date.now()) => Date.parse(value) <= now;

/* "today", "tomorrow", "on Friday", "on 14 January" */
export function onDay(value: string) {
  const days = daysUntil(value);
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days === -1) return 'yesterday';
  if (days > 1 && days < 7) return `on ${weekday(value)}`;
  return `on ${dayMonth(value)}`;
}

export function dayTitle(value: string) {
  const days = daysUntil(value);
  if (days === 0) return 'Today';
  if (days === -1) return 'Yesterday';
  return days > -7 ? weekday(value) : dayMonth(value);
}

export function ago(value: string | null) {
  if (!value) return 'never';
  const seconds = (Date.now() - Date.parse(value)) / 1000;
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return plural(Math.floor(seconds / 60), 'minute') + ' ago';
  if (seconds < 86400) return plural(Math.floor(seconds / 3600), 'hour') + ' ago';
  return plural(Math.floor(seconds / 86400), 'day') + ' ago';
}

export function plural(count: number, one: string, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`;
}

export function megabytes(bytes: number | null) {
  if (bytes == null) return null;
  const value = bytes / 1e6;
  if (value >= 1000) return `${(value / 1000).toFixed(2)} GB`;
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} MB`;
}

/* "31 of 84 MB" */
export function transferred(sent: number, total: number | null) {
  if (total == null) return megabytes(sent) as string;
  if (total >= 1e9) return `${(sent / 1e9).toFixed(2)} of ${(total / 1e9).toFixed(2)} GB`;
  const digits = total < 1e7 ? 1 : 0;
  return `${(sent / 1e6).toFixed(digits)} of ${(total / 1e6).toFixed(digits)} MB`;
}

export function timeLeft(seconds: number | null) {
  if (seconds == null) return null;
  if (seconds < 8) return 'a few seconds left';
  if (seconds < 55) return `about ${Math.ceil(seconds / 5) * 5} seconds left`;
  return `about ${plural(Math.max(1, Math.round(seconds / 60)), 'minute')} left`;
}

export function compareVersions(a: string, b: string) {
  const left = a.split(/[.\-+]/).map(Number);
  const right = b.split(/[.\-+]/).map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const difference = (left[i] || 0) - (right[i] || 0);
    if (difference) return Math.sign(difference);
  }
  return 0;
}
