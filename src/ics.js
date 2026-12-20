/**
 * RFC 5545 .ics calendar generator optimized for Apple iPhone Calendar.
 * Includes Europe/Berlin VTIMEZONE so CET/CEST times are always exact.
 */

function escapeIcsText(value) {
  return String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

/**
 * Fold lines longer than 75 UTF-8 octets per RFC 5545 section 3.1.
 */
function foldLine(line) {
  const maxBytes = 75;
  if (Buffer.byteLength(line, 'utf8') <= maxBytes) return line;
  const parts = [];
  let current = '';
  let currentBytes = 0;

  for (const ch of line) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (currentBytes + chBytes > maxBytes) {
      parts.push(current);
      current = ' ' + ch;
      currentBytes = 1 + chBytes;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current) parts.push(current);
  return parts.join('\r\n');
}

function formatUtcStamp(dateInput) {
  const d = dateInput ? new Date(dateInput) : new Date();
  const safe = Number.isNaN(d.getTime()) ? new Date() : d;
  const pad = (n) => String(n).padStart(2, '0');
  return (
    safe.getUTCFullYear() +
    pad(safe.getUTCMonth() + 1) +
    pad(safe.getUTCDate()) +
    'T' +
    pad(safe.getUTCHours()) +
    pad(safe.getUTCMinutes()) +
    pad(safe.getUTCSeconds()) +
    'Z'
  );
}

function addMinutesToLocalDateTime(dateStr, timeStr, minutesToAdd) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = timeStr.split(':').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, hh, mm, 0));
  dt.setUTCMinutes(dt.getUTCMinutes() + minutesToAdd);
  const pad = (n) => String(n).padStart(2, '0');
  return (
    dt.getUTCFullYear() +
    pad(dt.getUTCMonth() + 1) +
    pad(dt.getUTCDate()) +
    'T' +
    pad(dt.getUTCHours()) +
    pad(dt.getUTCMinutes()) +
    '00'
  );
}

function formatDateCompact(dateStr) {
  return dateStr.replace(/-/g, '');
}

function addOneDayCompact(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + 1));
  const pad = (n) => String(n).padStart(2, '0');
  return `${dt.getUTCFullYear()}${pad(dt.getUTCMonth() + 1)}${pad(dt.getUTCDate())}`;
}

function buildSummary(ride) {
  const parts = [];
  if (ride.status === 'cancelled') {
    parts.push('STORNIERT:');
  } else if (ride.status === 'uncertain') {
    parts.push('⚠️ PRÜFEN:');
  }
  const baseTitle = ride.title || [ride.pickup, ride.dropoff].filter(Boolean).join(' → ') || ride.customer || 'Taxifahrt';
  parts.push(baseTitle);
  if (ride.price) {
    parts.push(`(${ride.price})`);
  }
  return parts.join(' ');
}

function buildDescription(ride) {
  const lines = [];
  if (ride.price) lines.push(`Preis: ${ride.price}`);
  if (ride.notes) lines.push(`Notiz: ${ride.notes}`);
  if (ride.status === 'uncertain') {
    lines.push('Hinweis: Bitte im Notizbuch kurz gegenprüfen.');
  }
  return lines.join('\n');
}

const EUROPE_BERLIN_VTIMEZONE = [
  'BEGIN:VTIMEZONE',
  'TZID:Europe/Berlin',
  'X-LIC-LOCATION:Europe/Berlin',
  'BEGIN:DAYLIGHT',
  'TZOFFSETFROM:+0100',
  'TZOFFSETTO:+0200',
  'TZNAME:CEST',
  'DTSTART:19700329T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
  'END:DAYLIGHT',
  'BEGIN:STANDARD',
  'TZOFFSETFROM:+0200',
  'TZOFFSETTO:+0100',
  'TZNAME:CET',
  'DTSTART:19701025T030000',
  'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
  'END:STANDARD',
  'END:VTIMEZONE',
];

export function generateIcs(rides, options = {}) {
  const calendarName = options.calendarName || 'Taxifahrten';
  const timezone = options.timezone || 'Europe/Berlin';
  const reminderMin = Number.isFinite(options.reminderMin) ? options.reminderMin : 30;
  const defaultDurationMin = Number.isFinite(options.defaultDurationMin) ? options.defaultDurationMin : 45;

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//FahrtenSync//Taxi Notizbuch//DE',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calendarName)}`,
    `X-WR-TIMEZONE:${escapeIcsText(timezone)}`,
    'REFRESH-INTERVAL;VALUE=DURATION:PT15M',
    'X-PUBLISHED-TTL:PT15M',
  ];

  if (timezone === 'Europe/Berlin') {
    lines.push(...EUROPE_BERLIN_VTIMEZONE);
  }

  for (const ride of rides) {
    if (!ride.date || !/^\d{4}-\d{2}-\d{2}$/.test(ride.date)) continue;

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${ride.id}@fahrten-sync.local`);
    lines.push(`DTSTAMP:${formatUtcStamp(ride.updatedAt || ride.createdAt)}`);
    lines.push(`SEQUENCE:${ride.sequence || 0}`);

    const hasValidTime = /^\d{2}:\d{2}$/.test(ride.time || '');
    if (hasValidTime) {
      const startLocal = `${formatDateCompact(ride.date)}T${ride.time.replace(':', '')}00`;
      const endLocal = addMinutesToLocalDateTime(
        ride.date,
        ride.time,
        ride.durationMin || defaultDurationMin
      );
      lines.push(`DTSTART;TZID=${timezone}:${startLocal}`);
      lines.push(`DTEND;TZID=${timezone}:${endLocal}`);
    } else {
      lines.push(`DTSTART;VALUE=DATE:${formatDateCompact(ride.date)}`);
      lines.push(`DTEND;VALUE=DATE:${addOneDayCompact(ride.date)}`);
    }

    lines.push(`SUMMARY:${escapeIcsText(buildSummary(ride))}`);
    if (ride.pickup) {
      lines.push(`LOCATION:${escapeIcsText(ride.pickup)}`);
    }
    const desc = buildDescription(ride);
    if (desc) {
      lines.push(`DESCRIPTION:${escapeIcsText(desc)}`);
    }
    lines.push(`STATUS:${ride.status === 'cancelled' ? 'CANCELLED' : 'CONFIRMED'}`);

    if (hasValidTime && reminderMin > 0 && ride.status !== 'cancelled') {
      lines.push('BEGIN:VALARM');
      lines.push('ACTION:DISPLAY');
      lines.push(`TRIGGER:-PT${Math.round(reminderMin)}M`);
      lines.push(`DESCRIPTION:${escapeIcsText(buildSummary(ride))}`);
      lines.push('END:VALARM');
    }

    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');
  return lines.map(foldLine).join('\r\n') + '\r\n';
}
