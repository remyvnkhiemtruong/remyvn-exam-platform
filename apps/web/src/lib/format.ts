const VN_TIME_ZONE = 'Asia/Ho_Chi_Minh';

const vnCalendarDayFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: VN_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Compact Vietnamese date/time formatters without noisy ":00" seconds, locked to Asia/Ho_Chi_Minh. */
export function formatDateTimeShort(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const time = d.toLocaleTimeString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: VN_TIME_ZONE,
  });
  const date = d.toLocaleDateString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: VN_TIME_ZONE,
  });
  return `${time} · ${date}`;
}

export function formatTimeOnly(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: VN_TIME_ZONE,
  });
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
  const sameDay = vnCalendarDayFormatter.format(s) === vnCalendarDayFormatter.format(e);
  const sTime = s.toLocaleTimeString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: VN_TIME_ZONE,
  });
  const eTime = e.toLocaleTimeString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: VN_TIME_ZONE,
  });
  const sDate = s.toLocaleDateString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: VN_TIME_ZONE,
  });
  if (sameDay) {
    return `${sTime} – ${eTime} · ${sDate}`;
  }
  const eDate = e.toLocaleDateString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: VN_TIME_ZONE,
  });
  return `${sTime} ${sDate} – ${eTime} ${eDate}`;
}
