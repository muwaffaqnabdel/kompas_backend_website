export const STAGE_DP_CODES = ['STAGE_PERFORMANCE', 'STAGE_PBB', 'STAGE_VARFOR'];

const ALL_SCORING_CATEGORIES = ['PBB', 'DANTON', 'VARIASI', 'FORMASI', 'KOSTUM & MAKEUP'];
const PBB_FIELD_CATEGORIES = ['PBB', 'DANTON'];
const VARFOR_FIELD_CATEGORIES = ['VARIASI', 'FORMASI', 'KOSTUM & MAKEUP'];

export function isStageDpCode(code) {
  return STAGE_DP_CODES.includes(String(code || '').toUpperCase().trim());
}

export function normalizeCategoryToken(cat) {
  const upper = String(cat || '').toUpperCase().trim();
  if (!upper) return '';
  if (upper.includes('VARIASI') && upper.includes('FORMASI')) return 'VARIASI';
  if (upper.includes('PBB')) return 'PBB';
  if (upper.includes('DANTON') || upper.includes('PELETON') || upper.includes('KOMANDAN')) return 'DANTON';
  if (upper.includes('VARIASI')) return 'VARIASI';
  if (upper.includes('FORMASI')) return 'FORMASI';
  if (upper.includes('KOSTUM') || upper.includes('MAKE') || upper.includes('RIAS')) return 'KOSTUM & MAKEUP';
  return upper;
}

export function normalizeJudgeSpecialtiesList(specialties = []) {
  if (!Array.isArray(specialties) || specialties.length === 0) {
    return [...ALL_SCORING_CATEGORIES];
  }
  const expanded = new Set();
  for (const raw of specialties) {
    const upper = String(raw || '').toUpperCase().trim();
    if (!upper) continue;
    if (upper.includes('VARIASI') && upper.includes('FORMASI')) {
      expanded.add('VARIASI');
      expanded.add('FORMASI');
    } else {
      expanded.add(normalizeCategoryToken(upper));
    }
  }
  return expanded.size > 0 ? [...expanded] : [...ALL_SCORING_CATEGORIES];
}

export function getAllowedCategoriesForStageCode(code) {
  const upper = String(code || '').toUpperCase().trim();
  if (upper === 'STAGE_PBB') return [...PBB_FIELD_CATEGORIES];
  if (upper === 'STAGE_VARFOR') return [...VARFOR_FIELD_CATEGORIES];
  return [...ALL_SCORING_CATEGORIES];
}

export function resolveStageDpsMeta(dps = []) {
  const sorted = Array.isArray(dps)
    ? [...dps]
        .filter((d) => d && d.isActive !== false)
        .sort((a, b) => (a.orderIndex || 0) - (b.orderIndex || 0))
    : [];

  const maxOrder = sorted[sorted.length - 1]?.orderIndex || 4;
  const explicitStageDps = sorted.filter((d) => isStageDpCode(d.code));
  const stageDps =
    explicitStageDps.length > 0
      ? explicitStageDps
      : sorted[sorted.length - 1]
      ? [sorted[sorted.length - 1]]
      : [];

  // Primary stage fallback: Panggung Utama -> Panggung PBB -> pos terakhir
  const primaryStageDp =
    stageDps.find((d) => String(d.code || '').toUpperCase() === 'STAGE_PERFORMANCE') ||
    stageDps[0] ||
    sorted[sorted.length - 1] ||
    null;

  const stageOrder = primaryStageDp?.orderIndex || maxOrder || 4;

  return {
    sorted,
    stageDps,
    stageDp: primaryStageDp,
    stageOrder,
    maxOrder,
  };
}

/**
 * Evaluasi apakah tim sudah membuka akses penilaian untuk Juri tertentu
 * berdasarkan spesialisasi Juri & Pos Panggung (STAGE_PERFORMANCE / STAGE_PBB / STAGE_VARFOR).
 * Begitu tim PERNAH masuk pos panggung terkait (IN_PROGRESS atau COMPLETED), akses tetap terbuka
 * hingga Juri men-submit nilainya (anti terkunci mendadak saat pasukan pindah ke lapangan 2).
 */
export function evaluateJudgeTeamLockState(journeys = [], judgeSpecialties = [], eventDps = []) {
  const { stageDps } = resolveStageDpsMeta(eventDps);
  const normalizedJudgeCats = normalizeJudgeSpecialtiesList(judgeSpecialties);
  const stageDpIds = new Set(stageDps.map((d) => String(d.id)));
  const stageDpOrders = new Set(stageDps.map((d) => Number(d.orderIndex)));

  const reachedStageJourneys = (Array.isArray(journeys) ? journeys : []).filter((j) => {
    if (!j || !['IN_PROGRESS', 'COMPLETED'].includes(j.status)) return false;
    const dpCode = String(j.decisionPoint?.code || '').toUpperCase();
    return (
      isStageDpCode(dpCode) ||
      stageDpIds.has(String(j.dpId)) ||
      stageDpOrders.has(Number(j.decisionPoint?.orderIndex))
    );
  });

  // Cek apakah spesialisasi juri cocok dengan salah satu panggung yang pernah/sedang dimasuki
  const matchingStageDpsForJudge = stageDps.filter((dp) => {
    const allowed = getAllowedCategoriesForStageCode(dp.code);
    return normalizedJudgeCats.some((cat) => allowed.includes(cat));
  });

  // Jika tidak ada kecocokan eksplisit (mis. kategori kustom), fallback ke semua stage DP
  const requiredDps = matchingStageDpsForJudge.length > 0 ? matchingStageDpsForJudge : stageDps;
  const requiredDpIds = new Set(requiredDps.map((d) => String(d.id)));
  const requiredDpOrders = new Set(requiredDps.map((d) => Number(d.orderIndex)));

  const isScoringOpen = reachedStageJourneys.some(
    (j) =>
      requiredDpIds.has(String(j.dpId)) ||
      requiredDpOrders.has(Number(j.decisionPoint?.orderIndex)) ||
      (matchingStageDpsForJudge.length > 0 &&
        matchingStageDpsForJudge.some(
          (d) => String(d.code || '').toUpperCase() === String(j.decisionPoint?.code || '').toUpperCase()
        ))
  );

  const primaryRequiredDp = requiredDps[0] || null;
  const requiredStageLabel = primaryRequiredDp
    ? `POS ${String(primaryRequiredDp.orderIndex).padStart(2, '0')} (${String(primaryRequiredDp.name || '').replace(/^DP\s*\d+\s*[-—:]\s*/i, '').trim() || 'Panggung'})`
    : 'POS Panggung';

  return {
    isScoringOpen,
    requiredStageLabel,
    requiredStageOrder: primaryRequiredDp?.orderIndex || null,
    hasActiveStageNow: reachedStageJourneys.some((j) => j.status === 'IN_PROGRESS'),
  };
}

/**
 * Opsi 2 Timer Penampilan:
 * Setiap panggung (Panggung PBB / Panggung Varfor / Panggung Utama) mencatat stopwatch masing-masing
 * mulai dari 00:00, lalu otomatis dijumlahkan durasinya (beserta rincian per panggung) untuk Peserta & Penalti.
 */
export function buildCombinedStageTimer(journeys = [], eventDps = []) {
  const { stageDps, stageOrder, maxOrder } = resolveStageDpsMeta(eventDps);
  const stageDpIds = new Set(stageDps.map((d) => String(d.id)));
  const stageOrders = new Set(stageDps.map((d) => Number(d.orderIndex)));

  const stageJourneys = (Array.isArray(journeys) ? journeys : [])
    .filter((j) => {
      if (!j) return false;
      const code = String(j.decisionPoint?.code || j.dpCode || '').toUpperCase();
      if (isStageDpCode(code)) return true;
      if (j.dpId && stageDpIds.has(String(j.dpId))) return true;
      if (j.decisionPoint?.orderIndex != null && stageOrders.has(Number(j.decisionPoint.orderIndex))) {
        return true;
      }
      if (stageDps.length === 0 && (j.decisionPoint?.orderIndex === stageOrder || j.decisionPoint?.orderIndex === maxOrder)) {
        return true;
      }
      return false;
    })
    .sort((a, b) => {
      const ordA = a.decisionPoint?.orderIndex ?? 99;
      const ordB = b.decisionPoint?.orderIndex ?? 99;
      if (ordA !== ordB) return ordA - ordB;
      return new Date(a.enteredAt || 0).getTime() - new Date(b.enteredAt || 0).getTime();
    });

  if (stageJourneys.length === 0) return null;

  // Deduplikasi per dpId (ambil journey terbaru per pos panggung)
  const byDpMap = new Map();
  for (const j of stageJourneys) {
    const key = String(j.dpId || j.decisionPoint?.orderIndex || j.id);
    byDpMap.set(key, j);
  }
  const uniqueStageJourneys = [...byDpMap.values()];

  const segments = uniqueStageJourneys.map((j) => {
    const startedAt = j.startedAt || null;
    const completedAt = j.completedAt || null;
    const code = String(j.decisionPoint?.code || j.dpCode || '').toUpperCase();
    const orderIndex = j.decisionPoint?.orderIndex || null;
    const cleanName = String(j.decisionPoint?.name || '')
      .replace(/^DP\s*\d+\s*[-—:]\s*/i, '')
      .trim();
    const label =
      cleanName ||
      (code === 'STAGE_PBB'
        ? 'Panggung PBB'
        : code === 'STAGE_VARFOR'
        ? 'Panggung Varfor'
        : 'Panggung Utama');

    const segDurationSec =
      startedAt && completedAt
        ? Math.max(0, Math.round((new Date(completedAt).getTime() - new Date(startedAt).getTime()) / 1000))
        : null;

    let segStatus = 'IDLE';
    if (j.status === 'IN_PROGRESS') {
      if (startedAt && completedAt) segStatus = 'STOPPED';
      else if (startedAt) segStatus = 'RUNNING';
      else segStatus = 'IDLE';
    } else {
      segStatus = startedAt && completedAt ? 'COMPLETED' : 'IDLE';
    }

    return {
      dpId: j.dpId,
      dpCode: code,
      orderIndex,
      label,
      journeyStatus: j.status,
      status: segStatus,
      startedAt,
      completedAt,
      durationSeconds: segDurationSec,
    };
  });

  const activeSegment = segments.find((s) => s.journeyStatus === 'IN_PROGRESS') || null;
  const completedDurations = segments
    .filter((s) => s.durationSeconds !== null)
    .map((s) => s.durationSeconds);

  const totalCompletedDurationSec =
    completedDurations.length > 0
      ? completedDurations.reduce((acc, sec) => acc + sec, 0)
      : null;

  // Untuk stopwatch live saat tim berada di pos panggung aktif, status/startedAt mengikuti segmen aktif;
  // sementara totalDurationSeconds & durationSeconds saat stopped/selesai menjumlahkan seluruh segmen panggung (Opsi 2).
  const latestSegment = segments[segments.length - 1];
  const displayTarget = activeSegment || latestSegment;
  const completedPriorDurationSec = segments
    .filter((s) => s !== activeSegment && s.durationSeconds !== null)
    .reduce((acc, s) => acc + s.durationSeconds, 0);

  return {
    status: activeSegment
      ? activeSegment.status
      : totalCompletedDurationSec !== null
      ? 'COMPLETED'
      : 'IDLE',
    startedAt: displayTarget?.startedAt || null,
    completedAt: displayTarget?.completedAt || null,
    activeOrderIndex: activeSegment?.orderIndex || null,
    activeLabel: activeSegment?.label || null,
    activeSegmentDurationSeconds: activeSegment ? activeSegment.durationSeconds : null,
    completedPriorDurationSec,
    durationSeconds:
      activeSegment && activeSegment.status === 'RUNNING'
        ? null
        : totalCompletedDurationSec,
    totalDurationSeconds: totalCompletedDurationSec,
    segments,
  };
}
