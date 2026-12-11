export const DEFAULT_EVENT_PENALTY_CONFIG = {
  timePenaltyEnabled: true,
  timeLimitSeconds: 600, // 10 menit standar LKBB
  timePenaltyMode: 'PER_BLOCK', // 'PER_BLOCK' | 'FLAT'
  timePenaltyIntervalSeconds: 60, // tiap 60 detik (atau 1 blok keterlambatan)
  timePenaltyPoints: 50, // besaran pengurangan positif (ditampilkan sebagai -50)
  presets: [
    { id: 'preset-trashbag', label: 'Tidak mengumpulkan trashbag', points: 20 },
    { id: 'preset-garis', label: 'Melewati garis batas lapangan', points: 20 },
    { id: 'preset-dokumen', label: 'Dokumen / persyaratan tidak lengkap', points: 15 },
  ],
};

export function normalizeEventPenaltyConfig(raw) {
  let parsed = raw;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
  }
  const src = parsed && typeof parsed === 'object' ? parsed : {};
  const timePenaltyEnabled =
    src.timePenaltyEnabled !== undefined ? Boolean(src.timePenaltyEnabled) : DEFAULT_EVENT_PENALTY_CONFIG.timePenaltyEnabled;
  const timeLimitSeconds = Math.max(
    1,
    Math.round(Number(src.timeLimitSeconds ?? DEFAULT_EVENT_PENALTY_CONFIG.timeLimitSeconds) || 600)
  );
  const timePenaltyMode =
    String(src.timePenaltyMode || '').toUpperCase() === 'FLAT' ? 'FLAT' : 'PER_BLOCK';
  const timePenaltyIntervalSeconds = Math.max(
    1,
    Math.round(Number(src.timePenaltyIntervalSeconds ?? DEFAULT_EVENT_PENALTY_CONFIG.timePenaltyIntervalSeconds) || 60)
  );
  const timePenaltyPoints = Math.max(
    0,
    Number(src.timePenaltyPoints ?? DEFAULT_EVENT_PENALTY_CONFIG.timePenaltyPoints) || 0
  );

  const presets = Array.isArray(src.presets)
    ? src.presets
        .map((item, idx) => ({
          id: String(item?.id || `preset-${idx + 1}`).trim(),
          label: String(item?.label || '').trim(),
          points: Math.max(0, Number(item?.points) || 0),
        }))
        .filter((item) => item.label.length > 0)
    : DEFAULT_EVENT_PENALTY_CONFIG.presets.map((p) => ({ ...p }));

  return {
    timePenaltyEnabled,
    timeLimitSeconds,
    timePenaltyMode,
    timePenaltyIntervalSeconds,
    timePenaltyPoints,
    presets,
  };
}

export function normalizeParticipantPenaltyPayload(raw) {
  let parsed = raw;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
  }
  const src = parsed && typeof parsed === 'object' ? parsed : {};
  const tp = src.timePenalty && typeof src.timePenalty === 'object' ? src.timePenalty : {};
  const rawMode = String(tp.mode || 'AUTO').toUpperCase();
  const timeMode = ['AUTO', 'MANUAL', 'EXEMPT'].includes(rawMode) ? rawMode : 'AUTO';

  const otherPenalties = Array.isArray(src.otherPenalties)
    ? src.otherPenalties
        .map((item, idx) => {
          const qty = Math.max(1, Math.round(Number(item?.qty) || 1));
          const points = Math.max(0, Number(item?.points) || 0);
          return {
            id: String(item?.id || `item-${idx + 1}`).trim(),
            presetId: item?.presetId ? String(item.presetId) : null,
            label: String(item?.label || '').trim(),
            points,
            qty,
            note: String(item?.note || '').trim(),
          };
        })
        .filter((item) => item.label.length > 0 && item.points >= 0)
    : [];

  return {
    timePenalty: {
      mode: timeMode,
      points: Math.max(0, Number(tp.points) || 0),
      note: String(tp.note || '').trim(),
    },
    otherPenalties,
  };
}

export function computeAutoOvertimePenalty(durationSeconds, eventConfig) {
  const cfg = normalizeEventPenaltyConfig(eventConfig);
  if (!cfg.timePenaltyEnabled || durationSeconds == null || Number.isNaN(Number(durationSeconds))) {
    return {
      autoPoints: 0,
      overtimeSeconds: 0,
      isOvertime: false,
    };
  }
  const dur = Math.max(0, Math.round(Number(durationSeconds)));
  if (dur <= cfg.timeLimitSeconds) {
    return {
      autoPoints: 0,
      overtimeSeconds: 0,
      isOvertime: false,
    };
  }
  const overtimeSeconds = dur - cfg.timeLimitSeconds;
  let autoPoints = 0;
  if (cfg.timePenaltyMode === 'FLAT') {
    autoPoints = cfg.timePenaltyPoints;
  } else {
    const blocks = Math.ceil(overtimeSeconds / Math.max(1, cfg.timePenaltyIntervalSeconds));
    autoPoints = blocks * cfg.timePenaltyPoints;
  }
  return {
    autoPoints: Number(autoPoints.toFixed(2)),
    overtimeSeconds,
    isOvertime: true,
  };
}

export function computeParticipantPenaltySummary({
  durationSeconds = null,
  eventPenaltyConfig,
  participantPenaltyRaw = null,
}) {
  const cfg = normalizeEventPenaltyConfig(eventPenaltyConfig);
  const pState = normalizeParticipantPenaltyPayload(participantPenaltyRaw);
  const autoInfo = computeAutoOvertimePenalty(durationSeconds, cfg);

  let effectiveTimePoints = 0;
  if (pState.timePenalty.mode === 'EXEMPT') {
    effectiveTimePoints = 0;
  } else if (pState.timePenalty.mode === 'MANUAL') {
    effectiveTimePoints = Math.max(0, Number(pState.timePenalty.points) || 0);
  } else {
    effectiveTimePoints = autoInfo.autoPoints;
  }

  const otherItems = pState.otherPenalties.map((item) => ({
    ...item,
    subtotal: Number(((Number(item.points) || 0) * Math.max(1, Number(item.qty) || 1)).toFixed(2)),
  }));
  const otherPenaltyPoints = Number(
    otherItems.reduce((sum, item) => sum + item.subtotal, 0).toFixed(2)
  );

  const totalPenalty = Number((effectiveTimePoints + otherPenaltyPoints).toFixed(2));

  return {
    totalPenalty,
    timePenalty: {
      mode: pState.timePenalty.mode,
      points: effectiveTimePoints,
      autoPoints: autoInfo.autoPoints,
      durationSeconds: durationSeconds != null ? Math.round(Number(durationSeconds)) : null,
      timeLimitSeconds: cfg.timeLimitSeconds,
      overtimeSeconds: autoInfo.overtimeSeconds,
      isOvertime: autoInfo.isOvertime,
      note: pState.timePenalty.note || '',
    },
    otherPenaltyPoints,
    otherPenalties: otherItems,
  };
}

