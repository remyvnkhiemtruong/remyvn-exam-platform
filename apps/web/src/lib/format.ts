/** Compact Vietnamese date/time formatters without noisy ":00" seconds. */
export function formatDateTimeShort(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const time = d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
  const date = d.toLocaleDateString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
  return `${time} · ${date}`;
}

export function formatTimeOnly(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
}

export function isAlwaysOpenIso(iso: string | null | undefined): boolean {
  if (!iso) return false;
  const d = new Date(iso);
  return !Number.isNaN(d.getTime()) && d.getUTCFullYear() >= 2090;
}

export function formatSessionRange(startsAt: string, endsAt: string): string {
  const s = new Date(startsAt);
  const e = new Date(endsAt);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) {
    return '—';
  }
  if (e.getUTCFullYear() >= 2090) {
    return 'Mở tự do';
  }
  const sameDay =
    s.getFullYear() === e.getFullYear() &&
    s.getMonth() === e.getMonth() &&
    s.getDate() === e.getDate();
  const sTime = s.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
  const eTime = e.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
  const sDate = s.toLocaleDateString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
  if (sameDay) {
    return `${sTime} – ${eTime} · ${sDate}`;
  }
  const eDate = e.toLocaleDateString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
  return `${sTime} ${sDate} – ${eTime} ${eDate}`;
}
