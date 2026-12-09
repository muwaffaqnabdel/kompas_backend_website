import prisma from './prisma.js';
import { deleteJuriVoiceNotes } from './supabase.js';

export const VOICE_NOTE_RETENTION_DAYS = 7;
export const VOICE_NOTE_RETENTION_MS = VOICE_NOTE_RETENTION_DAYS * 24 * 60 * 60 * 1000;

const GLOBAL_SWEEP_INTERVAL_MS = 60 * 1000;
let lastGlobalSweepAt = 0;
let activePurgePromise = null;

/**
 * Menghitung tanggal kedaluwarsa voice note (7 hari setelah dipublikasikan).
 */
export function computeVoiceNoteExpiresAt(publishedAt) {
  if (!publishedAt) return null;
  const baseDate = publishedAt instanceof Date ? publishedAt : new Date(publishedAt);
  if (Number.isNaN(baseDate.getTime())) return null;
  return new Date(baseDate.getTime() + VOICE_NOTE_RETENTION_MS);
}

/**
 * Menghitung metadata retensi 7 hari untuk satu record ParticipantFeedback.
 */
export function getVoiceNoteRetentionMeta(fb, now = new Date()) {
  if (!fb) {
    return {
      retentionDays: VOICE_NOTE_RETENTION_DAYS,
      publishedAt: null,
      audioExpiresAt: null,
      audioDeletedAt: null,
      isAudioExpired: false,
      isAudioAvailable: false,
      remainingDays: 0,
      remainingHours: 0,
    };
  }

  const nowMs = (now instanceof Date ? now : new Date(now)).getTime();
  const isSent = fb.status === 'SENT';
  const publishedAtRaw = isSent ? fb.sentAt || fb.createdAt : null;
  const publishedDate = publishedAtRaw ? new Date(publishedAtRaw) : null;

  const expiresDate = fb.audioExpiresAt
    ? new Date(fb.audioExpiresAt)
    : isSent && publishedDate && !Number.isNaN(publishedDate.getTime())
      ? computeVoiceNoteExpiresAt(publishedDate)
      : null;

  const deletedDate = fb.audioDeletedAt ? new Date(fb.audioDeletedAt) : null;
  const hasDeletedRecord = Boolean(deletedDate && !Number.isNaN(deletedDate.getTime()));
  const expiresMs = expiresDate && !Number.isNaN(expiresDate.getTime()) ? expiresDate.getTime() : null;

  const isExpiredByTime = Boolean(isSent && expiresMs !== null && nowMs >= expiresMs);
  const isAudioExpired = Boolean(hasDeletedRecord || (fb.audioStorageUrl && isExpiredByTime));
  const isAudioAvailable = Boolean(fb.audioStorageUrl && !isAudioExpired);

  const msLeft = expiresMs !== null ? Math.max(0, expiresMs - nowMs) : 0;
  const remainingHours = isAudioAvailable ? Math.max(1, Math.ceil(msLeft / (60 * 60 * 1000))) : 0;
  const remainingDays = isAudioAvailable ? Math.max(1, Math.ceil(msLeft / (24 * 60 * 60 * 1000))) : 0;

  return {
    retentionDays: VOICE_NOTE_RETENTION_DAYS,
    publishedAt: publishedDate && !Number.isNaN(publishedDate.getTime()) ? publishedDate.toISOString() : null,
    audioExpiresAt: expiresDate && !Number.isNaN(expiresDate.getTime()) ? expiresDate.toISOString() : null,
    audioDeletedAt: deletedDate && !Number.isNaN(deletedDate.getTime()) ? deletedDate.toISOString() : null,
    isAudioExpired,
    isAudioAvailable,
    remainingDays,
    remainingHours,
  };
}

/**
 * Menambahkan query `?download=<filename>` agar Supabase Storage memaksa browser mengunduh file audio.
 */
export function buildVoiceNoteDownloadUrl(audioStorageUrl, suggestedName = 'voice-note-juri') {
  if (!audioStorageUrl) return null;
  const safeBase = String(suggestedName || 'voice-note-juri')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60) || 'voice-note-juri';

  const pathClean = String(audioStorageUrl).split('?')[0];
  const extMatch = pathClean.match(/\.([a-zA-Z0-9]{2,5})$/);
  const ext = extMatch ? extMatch[1].toLowerCase() : 'webm';
  const fileName = `${safeBase}.${ext}`;

  const sep = audioStorageUrl.includes('?') ? '&' : '?';
  return `${audioStorageUrl}${sep}download=${encodeURIComponent(fileName)}`;
}

/**
 * Membersihkan audioUrl kedaluwarsa pada in-memory state fallback.
 */
export function purgeExpiredMemoryVoiceNotes(feedbackList = [], now = new Date()) {
  if (!Array.isArray(feedbackList)) return 0;
  let purged = 0;
  const nowIso = (now instanceof Date ? now : new Date(now)).toISOString();

  for (let i = 0; i < feedbackList.length; i += 1) {
    const fb = feedbackList[i];
    if (!fb || !fb.audioStorageUrl || fb.status !== 'SENT') continue;
    const meta = getVoiceNoteRetentionMeta(fb, now);
    if (meta.isAudioExpired) {
      feedbackList[i] = {
        ...fb,
        audioStorageUrl: null,
        audioExpiresAt: meta.audioExpiresAt,
        audioDeletedAt: nowIso,
      };
      purged += 1;
    }
  }
  return purged;
}

/**
 * Menghapus otomatis file audio voice note di Supabase Storage dan membersihkan
 * kolom `audioStorageUrl` di database jika sudah melewati 7 hari sejak dipublikasikan.
 */
export async function purgeExpiredVoiceNotes({ participantId = null, force = false } = {}) {
  const now = new Date();
  const cutoff = new Date(now.getTime() - VOICE_NOTE_RETENTION_MS);

  const shouldRunGlobalSweep = force || now.getTime() - lastGlobalSweepAt >= GLOBAL_SWEEP_INTERVAL_MS;
  if (!participantId && !shouldRunGlobalSweep) {
    return { skipped: true, deletedFeedbackCount: 0, deletedStorageCount: 0 };
  }

  if (!participantId && activePurgePromise) {
    return activePurgePromise;
  }

  const runCleanup = async () => {
    try {
      const targetFilter = participantId && !shouldRunGlobalSweep ? { participantId } : {};

      const expiredRecords = await prisma.participantFeedback.findMany({
        where: {
          ...targetFilter,
          status: 'SENT',
          audioStorageUrl: { not: null },
          OR: [
            { audioExpiresAt: { lte: now } },
            {
              audioExpiresAt: null,
              OR: [
                { sentAt: { lte: cutoff } },
                { sentAt: null, createdAt: { lte: cutoff } },
              ],
            },
          ],
        },
        select: {
          id: true,
          participantId: true,
          audioStorageUrl: true,
          audioExpiresAt: true,
          sentAt: true,
          createdAt: true,
        },
        take: 200,
      });

      if (!participantId || shouldRunGlobalSweep) {
        lastGlobalSweepAt = now.getTime();
      }

      if (expiredRecords.length === 0) {
        return { skipped: false, deletedFeedbackCount: 0, deletedStorageCount: 0 };
      }

      const storageUrls = expiredRecords.map((r) => r.audioStorageUrl).filter(Boolean);
      const storageResult = await deleteJuriVoiceNotes(storageUrls);

      if (!storageResult.success && storageUrls.length > 0) {
        console.warn('[VOICE NOTE RETENTION WARN] Gagal hapus file Supabase, akan dicoba ulang nanti:', storageResult.error);
        return {
          skipped: false,
          deletedFeedbackCount: 0,
          deletedStorageCount: 0,
          error: storageResult.error,
        };
      }

      // Bersihkan URL audio di PostgreSQL agar hemat database & catat waktu penghapusan
      const updateResults = await Promise.all(
        expiredRecords.map((rec) =>
          prisma.participantFeedback.updateMany({
            where: {
              id: rec.id,
              audioStorageUrl: { not: null },
            },
            data: {
              audioStorageUrl: null,
              audioExpiresAt: rec.audioExpiresAt || computeVoiceNoteExpiresAt(rec.sentAt || rec.createdAt),
              audioDeletedAt: now,
            },
          })
        )
      );

      const deletedFeedbackCount = updateResults.reduce((sum, r) => sum + (r?.count || 0), 0);

      if (deletedFeedbackCount > 0) {
        try {
          await prisma.auditLog.create({
            data: {
              action: 'AUTO_PURGE_EXPIRED_VOICE_NOTES',
              resource: 'ParticipantFeedback',
              payload: JSON.stringify({
                retentionDays: VOICE_NOTE_RETENTION_DAYS,
                deletedFeedbackCount,
                deletedStorageCount: storageResult.deletedCount,
                purgedAt: now.toISOString(),
              }),
            },
          });
        } catch {
          // AuditLog kegagalan non-blocking
        }
      }

      return {
        skipped: false,
        deletedFeedbackCount,
        deletedStorageCount: storageResult.deletedCount,
      };
    } catch (err) {
      console.warn('[VOICE NOTE RETENTION ERROR]', err?.message || err);
      return {
        skipped: false,
        deletedFeedbackCount: 0,
        deletedStorageCount: 0,
        error: err?.message || 'Gagal membersihkan voice note kedaluwarsa.',
      };
    }
  };

  if (!participantId) {
    activePurgePromise = runCleanup().finally(() => {
      activePurgePromise = null;
    });
    return activePurgePromise;
  }

  return runCleanup();
}

