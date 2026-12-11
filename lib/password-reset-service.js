import prisma from '@/lib/prisma';
import { hashPassword } from '@/lib/auth';

const TEMP_PASSWORD_CHARSET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';

export function generateTemporaryPassword(length = 8) {
  let result = '';
  for (let i = 0; i < length; i += 1) {
    const idx = Math.floor(Math.random() * TEMP_PASSWORD_CHARSET.length);
    result += TEMP_PASSWORD_CHARSET[idx];
  }
  return result;
}

function resolvePlainPassword(rawPassword) {
  const trimmed = String(rawPassword || '').trim();
  if (!trimmed) {
    return generateTemporaryPassword(8);
  }
  if (trimmed.length < 6) {
    throw new Error('Password baru minimal 6 karakter.');
  }
  if (trimmed.length > 100) {
    throw new Error('Password baru maksimal 100 karakter.');
  }
  return trimmed;
}

async function applyUserPasswordReset({
  targetUserId,
  newPassword,
  actorUserId = null,
  eventId = null,
  actionName = 'RESET_USER_PASSWORD',
  resource = null,
}) {
  if (!targetUserId) {
    throw new Error('Akun pengguna target tidak ditemukan.');
  }

  const targetUser = await prisma.user.findUnique({
    where: { id: targetUserId },
    select: {
      id: true,
      email: true,
      fullName: true,
      globalRole: true,
      isActive: true,
    },
  });

  if (!targetUser) {
    throw new Error('Akun pengguna tidak ditemukan di database.');
  }

  if (targetUser.globalRole === 'SUPER_ADMIN') {
    throw new Error('Akun Super Admin tidak dapat direset melalui endpoint ini.');
  }

  const plainPassword = resolvePlainPassword(newPassword);
  const passwordHash = await hashPassword(plainPassword);

  await prisma.user.update({
    where: { id: targetUser.id },
    data: { passwordHash },
  });

  await prisma.auditLog.create({
    data: {
      eventId: eventId || null,
      userId: actorUserId || null,
      action: actionName,
      resource: resource || `User:${targetUser.id}`,
      payload: JSON.stringify({
        targetUserId: targetUser.id,
        targetEmail: targetUser.email,
        targetName: targetUser.fullName,
      }),
    },
  });

  return {
    userId: targetUser.id,
    email: targetUser.email,
    fullName: targetUser.fullName,
    temporaryPassword: plainPassword,
  };
}

/**
 * Reset password akun Peserta oleh Admin Panitia pada event terkait.
 */
export async function resetParticipantPasswordByPanitia({
  eventIdentifier,
  participantId,
  newPassword,
  actorUserId = null,
}) {
  if (!participantId) {
    throw new Error('ID kontingen peserta wajib disertakan.');
  }

  const participant = await prisma.participant.findUnique({
    where: { id: participantId },
    include: {
      event: { select: { id: true, slug: true } },
    },
  });

  if (!participant) {
    throw new Error('Data kontingen peserta tidak ditemukan.');
  }

  if (
    eventIdentifier &&
    participant.eventId !== eventIdentifier &&
    participant.event?.slug !== eventIdentifier
  ) {
    throw new Error('Kontingen ini tidak terdaftar pada event yang Anda kelola.');
  }

  if (!participant.userId) {
    throw new Error('Kontingen ini belum terhubung ke akun login peserta.');
  }

  const resetResult = await applyUserPasswordReset({
    targetUserId: participant.userId,
    newPassword,
    actorUserId,
    eventId: participant.eventId,
    actionName: 'PANITIA_RESET_PARTICIPANT_PASSWORD',
    resource: `Participant:${participant.id}`,
  });

  return {
    ...resetResult,
    participantId: participant.id,
    teamName: participant.teamName,
    schoolName: participant.schoolName,
  };
}

/**
 * Reset password akun Admin Panitia oleh Super Admin.
 */
export async function resetAdminPanitiaPasswordBySuperAdmin({
  targetUserId,
  newPassword,
  actorUserId = null,
}) {
  if (!targetUserId) {
    throw new Error('ID akun Admin Panitia wajib disertakan.');
  }

  const targetAdmin = await prisma.user.findUnique({
    where: { id: targetUserId },
    select: {
      id: true,
      userEvents: {
        where: { role: 'ADMIN_PANITIA' },
        select: { eventId: true },
        take: 1,
      },
    },
  });

  if (!targetAdmin) {
    throw new Error('Akun Admin Panitia tidak ditemukan.');
  }

  if (!targetAdmin.userEvents || targetAdmin.userEvents.length === 0) {
    throw new Error('Akun tersebut tidak memiliki penugasan sebagai Admin Panitia.');
  }

  return await applyUserPasswordReset({
    targetUserId: targetAdmin.id,
    newPassword,
    actorUserId,
    eventId: targetAdmin.userEvents[0]?.eventId || null,
    actionName: 'SUPER_ADMIN_RESET_ADMIN_PASSWORD',
    resource: `User:${targetAdmin.id}`,
  });
}

