const CLOSED_EVENT_STATUSES = ['LIVE', 'SCORING_REVIEW', 'PUBLISHED', 'ARCHIVED'];

/**
 * Ekstrak angka kuota maksimal tim dari input angka atau teks (misal "35 Tim" -> 35).
 * Nilai 0, kosong, atau <= 0 dianggap tanpa batas (null).
 */
export function parseQuotaNumber(rawQuota) {
  if (rawQuota === null || rawQuota === undefined || rawQuota === '') return null;
  if (typeof rawQuota === 'number') {
    return Number.isFinite(rawQuota) && rawQuota > 0 ? Math.floor(rawQuota) : null;
  }
  const match = String(rawQuota).match(/\d+/);
  if (!match) return null;
  const num = parseInt(match[0], 10);
  return Number.isFinite(num) && num > 0 ? num : null;
}

/**
 * Parse input batas akhir pendaftaran menjadi Date akhir hari (23:59:59.999 WIB / +07:00).
 * Mengembalikan null jika kosong atau format tidak valid.
 */
export function parseDeadlineEndOfDay(rawDeadline) {
  if (!rawDeadline) return null;

  if (rawDeadline instanceof Date) {
    if (Number.isNaN(rawDeadline.getTime())) return null;
    const yyyy = rawDeadline.getUTCFullYear();
    const mm = String(rawDeadline.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(rawDeadline.getUTCDate()).padStart(2, '0');
    return new Date(`${yyyy}-${mm}-${dd}T23:59:59.999+07:00`);
  }

  const trimmed = String(rawDeadline).trim();
  if (!trimmed) return null;

  const ymdMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (ymdMatch) {
    return new Date(`${ymdMatch[1]}-${ymdMatch[2]}-${ymdMatch[3]}T23:59:59.999+07:00`);
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  const yyyy = parsed.getFullYear();
  const mm = String(parsed.getMonth() + 1).padStart(2, '0');
  const dd = String(parsed.getDate()).padStart(2, '0');
  return new Date(`${yyyy}-${mm}-${dd}T23:59:59.999+07:00`);
}

/**
 * Evaluasi menyeluruh apakah pendaftaran tim baru untuk sebuah event masih terbuka.
 */
export function evaluateRegistrationWindow(event = {}, registeredCountOverride = null, nowDate = new Date()) {
  const registeredCount = Number(
    registeredCountOverride !== null && registeredCountOverride !== undefined
      ? registeredCountOverride
      : event.totalParticipantsCount ?? event._count?.participants ?? 0
  );

  const maxQuota = parseQuotaNumber(event.maxQuota ?? event.quota);
  const deadlineEnd = parseDeadlineEndOfDay(event.registrationDeadline);

  const isStatusClosed = CLOSED_EVENT_STATUSES.includes(event.status);
  const isQuotaFull = maxQuota !== null && registeredCount >= maxQuota;
  const isDeadlinePassed = Boolean(deadlineEnd && nowDate.getTime() > deadlineEnd.getTime());
  const remainingSlots = maxQuota !== null ? Math.max(0, maxQuota - registeredCount) : null;
  const isRegistrationClosed = isStatusClosed || isQuotaFull || isDeadlinePassed;

  let closeReason = null;
  let closeLabel = null;
  if (isStatusClosed) {
    closeReason = 'STATUS_CLOSED';
    closeLabel = 'Pendaftaran Ditutup';
  } else if (isQuotaFull) {
    closeReason = 'QUOTA_FULL';
    closeLabel = `Kuota Penuh (${registeredCount}/${maxQuota} Tim)`;
  } else if (isDeadlinePassed) {
    closeReason = 'DEADLINE_PASSED';
    closeLabel = 'Batas Pendaftaran Berakhir';
  }

  return {
    maxQuota,
    registeredCount,
    remainingSlots,
    isQuotaFull,
    isDeadlinePassed,
    isStatusClosed,
    isRegistrationClosed,
    closeReason,
    closeLabel,
  };
}

