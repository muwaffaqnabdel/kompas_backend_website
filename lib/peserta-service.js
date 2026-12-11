import prisma from '@/lib/prisma';
import { deletePesertaStorageFile } from '@/lib/supabase';
import { notifyEventResultsPublished, sendPushToUser } from '@/lib/push-service';
import { evaluateRegistrationWindow } from '@/lib/registration-rules';
import {
  buildVoiceNoteDownloadUrl,
  getVoiceNoteRetentionMeta,
  purgeExpiredVoiceNotes,
} from '@/lib/voice-note-retention';
import {
  normalizeEventPenaltyConfig,
  normalizeParticipantPenaltyPayload,
  computeParticipantPenaltySummary,
} from '@/lib/penalty-utils';

const DEFAULT_DOC_REQUIREMENTS = [
  {
    id: 'req-kartu-pelajar',
    title: 'File Kartu Pelajar (Kolektif Anggota)',
    description: 'Scan kartu pelajar resmi dari seluruh anggota pasukan dalam 1 file PDF atau Word.',
    isRequired: true,
    allowedFormats: 'PDF, DOC, DOCX',
    maxSizeMb: 10,
  },
  {
    id: 'req-surat-rekomendasi',
    title: 'Surat Rekomendasi / Pengantar Sekolah',
    description: 'Surat tugas dan rekomendasi resmi dari Kepala Sekolah berstempel basah.',
    isRequired: true,
    allowedFormats: 'PDF, DOC, DOCX',
    maxSizeMb: 10,
  },
  {
    id: 'req-bukti-bayar',
    title: 'Bukti Transfer Pendaftaran',
    description: 'Struk atau tangkapan layar transfer biaya pendaftaran event.',
    isRequired: true,
    allowedFormats: 'PDF, JPG, PNG',
    maxSizeMb: 5,
  },
];

export async function getOrInitContingentProfile(userId) {
  const [user, profile] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, fullName: true, email: true, phone: true },
    }),
    prisma.contingentProfile.findUnique({
      where: { userId },
      include: {
        members: {
          where: { isActive: true },
          orderBy: { createdAt: 'asc' },
        },
      },
    }),
  ]);

  if (!profile) {
    return {
      exists: false,
      profile: {
        id: null,
        userId,
        schoolName: '',
        defaultTeamName: '',
        category: 'SMA/SMK/MA',
        coachName: user?.fullName || '',
        officialPhone: user?.phone || '',
      },
      members: [],
      user,
    };
  }

  return {
    exists: true,
    profile: {
      id: profile.id,
      userId: profile.userId,
      schoolName: profile.schoolName,
      defaultTeamName: profile.defaultTeamName || '',
      category: profile.category || 'SMA/SMK/MA',
      coachName: profile.coachName || '',
      officialPhone: profile.officialPhone || '',
      updatedAt: profile.updatedAt,
    },
    members: profile.members.map((m) => ({
      id: m.id,
      profileId: m.profileId,
      fullName: m.fullName,
      ttl: m.ttl || '',
      nisn: m.nisn || '',
      defaultRole: m.defaultRole || 'PASUKAN',
      photoUrl: m.photoUrl || null,
      photoStoragePath: m.photoStoragePath || null,
      createdAt: m.createdAt,
    })),
    user,
  };
}

export async function upsertContingentProfile(userId, payload = {}) {
  const schoolName = String(payload.schoolName || '').trim();
  if (!schoolName) {
    throw new Error('Nama sekolah / instansi wajib diisi.');
  }

  const profile = await prisma.contingentProfile.upsert({
    where: { userId },
    create: {
      userId,
      schoolName,
      defaultTeamName: String(payload.defaultTeamName || '').trim() || null,
      category: String(payload.category || 'SMA/SMK/MA').trim(),
      coachName: String(payload.coachName || '').trim() || null,
      officialPhone: String(payload.officialPhone || '').trim() || null,
    },
    update: {
      schoolName,
      defaultTeamName: String(payload.defaultTeamName || '').trim() || null,
      category: String(payload.category || 'SMA/SMK/MA').trim(),
      coachName: String(payload.coachName || '').trim() || null,
      officialPhone: String(payload.officialPhone || '').trim() || null,
    },
    include: {
      members: {
        where: { isActive: true },
        orderBy: { createdAt: 'asc' },
      },
    },
  });

  return {
    exists: true,
    profile: {
      id: profile.id,
      userId: profile.userId,
      schoolName: profile.schoolName,
      defaultTeamName: profile.defaultTeamName || '',
      category: profile.category || 'SMA/SMK/MA',
      coachName: profile.coachName || '',
      officialPhone: profile.officialPhone || '',
      updatedAt: profile.updatedAt,
    },
    members: profile.members,
  };
}

async function ensureProfileForUser(userId, fallbackSchool = '') {
  let profile = await prisma.contingentProfile.findUnique({ where: { userId } });
  if (!profile) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { fullName: true, phone: true },
    });
    profile = await prisma.contingentProfile.create({
      data: {
        userId,
        schoolName: fallbackSchool || user?.fullName || 'Kontingen Paskibra',
        category: 'SMA/SMK/MA',
        coachName: user?.fullName || null,
        officialPhone: user?.phone || null,
      },
    });
  }
  return profile;
}

export async function createContingentMember(userId, payload = {}) {
  const fullName = String(payload.fullName || '').trim();
  if (!fullName) {
    throw new Error('Nama lengkap anggota wajib diisi.');
  }

  const profile = await ensureProfileForUser(userId, payload.schoolName);

  const member = await prisma.contingentMember.create({
    data: {
      profileId: profile.id,
      fullName,
      ttl: String(payload.ttl || '').trim() || null,
      nisn: String(payload.nisn || '').trim() || null,
      defaultRole: String(payload.defaultRole || 'PASUKAN').trim().toUpperCase(),
      photoUrl: payload.photoUrl || null,
      photoStoragePath: payload.photoStoragePath || null,
      isActive: true,
    },
  });

  return member;
}

export async function updateContingentMember(userId, memberId, payload = {}) {
  const existing = await prisma.contingentMember.findUnique({
    where: { id: memberId },
    include: { profile: { select: { userId: true } } },
  });

  if (!existing || existing.profile.userId !== userId) {
    throw new Error('Anggota tidak ditemukan atau bukan milik profil Anda.');
  }

  const data = {};
  if (payload.fullName !== undefined) {
    const name = String(payload.fullName).trim();
    if (!name) throw new Error('Nama lengkap anggota tidak boleh kosong.');
    data.fullName = name;
  }
  if (payload.ttl !== undefined) data.ttl = String(payload.ttl || '').trim() || null;
  if (payload.nisn !== undefined) data.nisn = String(payload.nisn || '').trim() || null;
  if (payload.defaultRole !== undefined) {
    data.defaultRole = String(payload.defaultRole || 'PASUKAN').trim().toUpperCase();
  }
  if (payload.photoUrl !== undefined) data.photoUrl = payload.photoUrl;
  if (payload.photoStoragePath !== undefined) data.photoStoragePath = payload.photoStoragePath;

  const updated = await prisma.contingentMember.update({
    where: { id: memberId },
    data,
  });

  return updated;
}

export async function saveContingentProfileBatch(
  userId,
  { profilePayload = {}, membersPayload = [], deletedIds = [], photoFilesMap = new Map() }
) {
  const schoolName = String(profilePayload.schoolName || '').trim();
  if (!schoolName) {
    throw new Error('Nama sekolah / instansi wajib diisi.');
  }

  const savedProfile = await prisma.contingentProfile.upsert({
    where: { userId },
    create: {
      userId,
      schoolName,
      defaultTeamName: String(profilePayload.defaultTeamName || '').trim() || null,
      category: String(profilePayload.category || 'SMA/SMK/MA').trim(),
      coachName: String(profilePayload.coachName || '').trim() || null,
      officialPhone: String(profilePayload.officialPhone || '').trim() || null,
    },
    update: {
      schoolName,
      defaultTeamName: String(profilePayload.defaultTeamName || '').trim() || null,
      category: String(profilePayload.category || 'SMA/SMK/MA').trim(),
      coachName: String(profilePayload.coachName || '').trim() || null,
      officialPhone: String(profilePayload.officialPhone || '').trim() || null,
    },
  });

  // 1. Hapus anggota yang ditandai dihapus oleh user
  const cleanDeletedIds = Array.isArray(deletedIds)
    ? deletedIds.map((id) => String(id || '').trim()).filter(Boolean)
    : [];
  if (cleanDeletedIds.length > 0) {
    const toDelete = await prisma.contingentMember.findMany({
      where: { id: { in: cleanDeletedIds }, profileId: savedProfile.id },
      select: { id: true, photoUrl: true, photoStoragePath: true },
    });
    if (toDelete.length > 0) {
      await prisma.contingentMember.deleteMany({
        where: { id: { in: toDelete.map((d) => d.id) }, profileId: savedProfile.id },
      });
      for (const old of toDelete) {
        if (old.photoStoragePath && old.photoUrl) {
          const baseUrl = old.photoUrl.split('?')[0];
          const usedInEvent = await prisma.participantMember.findFirst({
            where: { photoUrl: { startsWith: baseUrl } },
            select: { id: true },
          });
          if (!usedInEvent) {
            void deletePesertaStorageFile(old.photoStoragePath).catch(() => {});
          }
        }
      }
    }
  }

  // 2. Upsert anggota (create baru atau update existing) + unggah pas foto baru secara paralel
  const existingDbMembers = await prisma.contingentMember.findMany({
    where: { profileId: savedProfile.id },
    select: { id: true },
  });
  const existingIdSet = new Set(existingDbMembers.map((m) => m.id));
  const photoWarnings = [];

  for (const rawItem of Array.isArray(membersPayload) ? membersPayload : []) {
    const fullName = String(rawItem?.fullName || '').trim();
    if (!fullName) continue;

    const clientKey = String(rawItem?.clientKey || rawItem?.id || '').trim();
    const roleVal = String(rawItem?.defaultRole || 'PASUKAN').trim().toUpperCase();
    const baseData = {
      fullName,
      ttl: String(rawItem?.ttl || '').trim() || null,
      nisn: String(rawItem?.nisn || '').trim() || null,
      defaultRole: roleVal,
      isActive: true,
    };

    const isExisting = rawItem?.id && existingIdSet.has(rawItem.id) && !rawItem.isNew;
    let memberRecord;
    if (isExisting) {
      memberRecord = await prisma.contingentMember.update({
        where: { id: rawItem.id },
        data: baseData,
      });
    } else {
      memberRecord = await prisma.contingentMember.create({
        data: {
          profileId: savedProfile.id,
          ...baseData,
          photoUrl: null,
          photoStoragePath: null,
        },
      });
    }

    const photoFile = clientKey ? photoFilesMap.get(clientKey) : null;
    if (photoFile) {
      try {
        const { uploadMemberPhoto } = await import('@/lib/supabase');
        const buffer = Buffer.from(await photoFile.arrayBuffer());
        const uploaded = await uploadMemberPhoto(buffer, {
          userId,
          memberId: memberRecord.id,
          mimeType: photoFile.type || 'image/webp',
        });
        if (uploaded.success) {
          await prisma.contingentMember.update({
            where: { id: memberRecord.id },
            data: {
              photoUrl: uploaded.photoUrl,
              photoStoragePath: uploaded.storagePath,
            },
          });
        } else {
          photoWarnings.push(`${fullName}: ${uploaded.error || 'gagal unggah foto'}`);
        }
      } catch (err) {
        photoWarnings.push(`${fullName}: ${err?.message || 'gagal unggah foto'}`);
      }
    }
  }

  const finalMembers = await prisma.contingentMember.findMany({
    where: { profileId: savedProfile.id, isActive: true },
    orderBy: { createdAt: 'asc' },
  });

  return {
    exists: true,
    profile: {
      id: savedProfile.id,
      userId: savedProfile.userId,
      schoolName: savedProfile.schoolName,
      defaultTeamName: savedProfile.defaultTeamName || '',
      category: savedProfile.category || 'SMA/SMK/MA',
      coachName: savedProfile.coachName || '',
      officialPhone: savedProfile.officialPhone || '',
      updatedAt: savedProfile.updatedAt,
    },
    members: finalMembers.map((m) => ({
      id: m.id,
      profileId: m.profileId,
      fullName: m.fullName,
      ttl: m.ttl || '',
      nisn: m.nisn || '',
      defaultRole: m.defaultRole || 'PASUKAN',
      photoUrl: m.photoUrl || null,
      photoStoragePath: m.photoStoragePath || null,
      createdAt: m.createdAt,
    })),
    warning:
      photoWarnings.length > 0
        ? `Data tersimpan, namun ${photoWarnings.length} foto gagal diunggah (${photoWarnings[0]}).`
        : null,
  };
}

export async function deleteContingentMember(userId, memberId) {
  const existing = await prisma.contingentMember.findUnique({
    where: { id: memberId },
    include: { profile: { select: { userId: true } } },
  });

  if (!existing || existing.profile.userId !== userId) {
    throw new Error('Anggota tidak ditemukan atau bukan milik profil Anda.');
  }

  await prisma.contingentMember.delete({ where: { id: memberId } });

  // Hapus file pas foto di Supabase Storage HANYA jika tidak sedang dipakai oleh snapshot pendaftaran event manapun
  if (existing.photoStoragePath && existing.photoUrl) {
    const basePhotoUrl = existing.photoUrl.split('?')[0];
    const usedInEvent = await prisma.participantMember.findFirst({
      where: {
        photoUrl: { startsWith: basePhotoUrl },
      },
      select: { id: true },
    });
    if (!usedInEvent) {
      await deletePesertaStorageFile(existing.photoStoragePath);
    }
  }

  return { deletedId: memberId };
}

function buildDocumentChecklist(requirements, uploadedDocs) {
  const reqList =
    Array.isArray(requirements) && requirements.length > 0
      ? requirements
      : DEFAULT_DOC_REQUIREMENTS;

  return reqList.map((req) => {
    const matched = (uploadedDocs || []).find(
      (d) =>
        (d.requirementId && d.requirementId === req.id) ||
        String(d.docType || '').toLowerCase() === String(req.title || '').toLowerCase()
    );
    return {
      requirementId: req.id,
      title: req.title,
      description: req.description || '',
      isRequired: req.isRequired !== false,
      allowedFormats: `${req.allowedFormats || 'PDF, DOC, DOCX'} (Maks. ${req.maxSizeMb || 10}MB)`,
      maxSizeMb: req.maxSizeMb || 10,
      templateUrl: req.templateUrl || null,
      templateName: req.templateName || null,
      documentId: matched?.id || null,
      fileName: matched?.fileName || null,
      fileSize: matched?.fileSize || null,
      fileUrl: matched?.fileUrl || null,
      uploadedAt: matched?.uploadedAt || null,
      status: matched
        ? matched.status === 'APPROVED'
          ? 'VERIFIED'
          : matched.status === 'REJECTED'
          ? 'REJECTED'
          : 'PENDING'
        : 'EMPTY',
      rejectionNote: matched?.rejectionNote || null,
    };
  });
}

function parseEventTimeline(timelineJson) {
  if (!timelineJson) return null;
  try {
    const parsed = typeof timelineJson === 'string' ? JSON.parse(timelineJson) : timelineJson;
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    return parsed
      .filter((s) => s && String(s.title || '').trim())
      .map((s, idx) => ({
        id: s.id || `step-${idx + 1}`,
        title: String(s.title).trim(),
        date: String(s.date || '').trim(),
        description: String(s.description || '').trim(),
        status: ['AUTO', 'COMPLETED', 'CURRENT', 'UPCOMING'].includes(s.status) ? s.status : 'AUTO',
      }));
  } catch {
    return null;
  }
}

async function fetchRawEventTimelineMap() {
  const map = new Map();
  try {
    const rows = await prisma.$queryRaw`SELECT id, "timelineJson" FROM "Event"`;
    for (const r of rows || []) {
      map.set(r.id, r.timelineJson ?? null);
    }
  } catch (err) {
    console.warn('[PESERTA RAW TIMELINE WARN]', err?.message);
  }
  return map;
}

function formatRegistration(p, requirements = [], rawTimelineJson = null) {
  const docChecklist = buildDocumentChecklist(requirements, p.documents);
  const completedDocs = docChecklist.filter((d) => d.status !== 'EMPTY').length;
  const verifiedDocs = docChecklist.filter((d) => d.status === 'VERIFIED').length;
  const effectiveTimelineJson = rawTimelineJson !== null ? rawTimelineJson : p.event?.timelineJson ?? null;

  return {
    id: p.id,
    eventId: p.eventId,
    eventName: p.event?.name || 'Event LKBB',
    eventSlug: p.event?.slug || '',
    eventDate: p.event?.eventDate || null,
    eventLocation: p.event?.location || '',
    eventStatus: p.event?.status || 'REGISTRATION_OPEN',
    eventTimeline: parseEventTimeline(effectiveTimelineJson),
    eventTechnicalMeeting: p.event?.technicalMeeting
      ? {
          meetingDate: p.event.technicalMeeting.meetingDate,
          zoomUrl: p.event.technicalMeeting.zoomUrl,
          notulenUrl: p.event.technicalMeeting.notulenUrl,
          isPublished: Boolean(p.event.technicalMeeting.isPublished),
        }
      : null,
    resultsPublished: Boolean(p.event?.resultsPublished),
    teamName: p.teamName,
    schoolName: p.schoolName,
    category: p.category,
    registrationNumber: p.registrationNumber,
    queueNumber: p.queueNumber,
    performanceTime: p.performanceTime,
    status: p.status,
    revisionNotes: p.revisionNotes,
    totalScore: p.totalScore,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    membersCount: p.members?.length || 0,
    members: (p.members || []).map((m) => ({
      id: m.id,
      sourceMemberId: m.sourceMemberId || null,
      fullName: m.fullName,
      roleInTeam: m.roleInTeam || 'PASUKAN',
      ttl: m.ttl || '',
      nisn: m.nisn || '',
      photoUrl: m.photoUrl || null,
    })),
    documents: docChecklist,
    docsSummary: {
      total: docChecklist.length,
      uploaded: completedDocs,
      verified: verifiedDocs,
    },
  };
}

export async function getPesertaRegistrations(userId) {
  const participants = await prisma.participant.findMany({
    where: { userId },
    include: {
      event: {
        select: {
          id: true,
          name: true,
          slug: true,
          eventDate: true,
          location: true,
          status: true,
          resultsPublished: true,
          technicalMeeting: {
            select: {
              meetingDate: true,
              zoomUrl: true,
              notulenUrl: true,
              isPublished: true,
            },
          },
        },
      },
      members: {
        orderBy: { id: 'asc' },
      },
      documents: {
        orderBy: { uploadedAt: 'desc' },
      },
    },
    orderBy: { createdAt: 'desc' },
  });

  const eventIds = [...new Set(participants.map((p) => p.eventId))];
  const [allReqs, timelineMap] = await Promise.all([
    eventIds.length > 0
      ? prisma.eventDocumentRequirement.findMany({
          where: { eventId: { in: eventIds } },
          orderBy: { orderIndex: 'asc' },
        })
      : [],
    fetchRawEventTimelineMap(),
  ]);

  const reqByEvent = new Map();
  for (const r of allReqs) {
    if (!reqByEvent.has(r.eventId)) reqByEvent.set(r.eventId, []);
    reqByEvent.get(r.eventId).push(r);
  }

  return participants.map((p) =>
    formatRegistration(p, reqByEvent.get(p.eventId) || [], timelineMap.get(p.eventId) ?? null)
  );
}

export async function getPesertaRegistrationDetail(userId, participantId) {
  const participant = await prisma.participant.findFirst({
    where: { id: participantId, userId },
    include: {
      event: {
        select: {
          id: true,
          name: true,
          slug: true,
          eventDate: true,
          location: true,
          status: true,
          resultsPublished: true,
          technicalMeeting: {
            select: {
              meetingDate: true,
              zoomUrl: true,
              notulenUrl: true,
              isPublished: true,
            },
          },
        },
      },
      members: { orderBy: { id: 'asc' } },
      documents: { orderBy: { uploadedAt: 'desc' } },
    },
  });

  if (!participant) return null;

  const [reqs, timelineMap] = await Promise.all([
    prisma.eventDocumentRequirement.findMany({
      where: { eventId: participant.eventId },
      orderBy: { orderIndex: 'asc' },
    }),
    fetchRawEventTimelineMap(),
  ]);

  return formatRegistration(participant, reqs, timelineMap.get(participant.eventId) ?? null);
}

async function getEventRegistrationLimits(db, eventId) {
  try {
    const rows = await db.$queryRaw`
      SELECT "maxQuota", "registrationDeadline"
      FROM "Event"
      WHERE id = ${eventId}
      LIMIT 1
    `;
    const row = rows?.[0];
    return {
      maxQuota: row?.maxQuota !== undefined && row?.maxQuota !== null ? Number(row.maxQuota) : null,
      registrationDeadline: row?.registrationDeadline ?? null,
    };
  } catch {
    return { maxQuota: null, registrationDeadline: null };
  }
}

export async function registerTeamToEvent(userId, payload = {}) {
  const { eventId, teamName, schoolName, category, selectedMembers = [] } = payload;

  if (!eventId) throw new Error('Event tujuan wajib dipilih.');
  const cleanTeamName = String(teamName || '').trim();
  const cleanSchoolName = String(schoolName || '').trim();
  if (!cleanTeamName) throw new Error('Nama pasukan / tim wajib diisi.');
  if (!cleanSchoolName) throw new Error('Nama sekolah / kontingen wajib diisi.');

  const event = await prisma.event.findFirst({
    where: { OR: [{ id: eventId }, { slug: eventId }] },
  });
  if (!event) {
    throw new Error('Event lomba tidak ditemukan di database.');
  }

  const rawLimits = await getEventRegistrationLimits(prisma, event.id);
  const currentParticipantCount = await prisma.participant.count({
    where: { eventId: event.id },
  });
  const preCheck = evaluateRegistrationWindow(
    {
      ...event,
      maxQuota: event.maxQuota !== undefined ? event.maxQuota : rawLimits.maxQuota,
      registrationDeadline:
        event.registrationDeadline !== undefined
          ? event.registrationDeadline
          : rawLimits.registrationDeadline,
    },
    currentParticipantCount
  );

  if (preCheck.isStatusClosed) {
    throw new Error(`Pendaftaran untuk event "${event.name}" sudah ditutup (status: ${event.status}).`);
  }
  if (preCheck.isQuotaFull) {
    throw new Error(
      `Pendaftaran ditutup: Kuota peserta event "${event.name}" sudah penuh (${preCheck.registeredCount}/${preCheck.maxQuota} tim).`
    );
  }
  if (preCheck.isDeadlinePassed) {
    throw new Error(
      `Pendaftaran ditutup: Batas akhir pendaftaran event "${event.name}" telah berakhir.`
    );
  }

  // Izinkan 1 sekolah mendaftar >1 tim (misal Tim A & Tim B), cegah hanya jika nama tim persis sama di event yang sama
  const duplicateTeam = await prisma.participant.findFirst({
    where: {
      eventId: event.id,
      userId,
      teamName: { equals: cleanTeamName, mode: 'insensitive' },
    },
    select: { id: true },
  });
  if (duplicateTeam) {
    throw new Error(
      `Tim "${cleanTeamName}" sudah terdaftar pada event "${event.name}". Gunakan nama tim berbeda jika ingin mendaftarkan tim kedua (misal "${cleanTeamName} B").`
    );
  }

  // Ambil anggota master profil untuk memvalidasi snapshot URL pas foto jika sourceMemberId disertakan
  const userProfile = await prisma.contingentProfile.findUnique({
    where: { userId },
    include: { members: true },
  });
  const masterMemberMap = new Map((userProfile?.members || []).map((m) => [m.id, m]));

  // Siapkan anggota snapshot + simpan anggota baru ke Profil jika diminta (`saveToProfile: true`)
  const normalizedMembers = [];
  for (const item of Array.isArray(selectedMembers) ? selectedMembers : []) {
    const fullName = String(item.fullName || '').trim();
    if (!fullName) continue;

    let sourceMemberId = item.sourceMemberId || null;
    let photoUrl = item.photoUrl || null;
    let ttl = String(item.ttl || '').trim() || null;
    let nisn = String(item.nisn || '').trim() || null;
    const roleInTeam = String(item.roleInTeam || item.defaultRole || 'PASUKAN').trim().toUpperCase();

    if (sourceMemberId && masterMemberMap.has(sourceMemberId)) {
      const master = masterMemberMap.get(sourceMemberId);
      photoUrl = photoUrl || master.photoUrl || null;
      ttl = ttl || master.ttl || null;
      nisn = nisn || master.nisn || null;
    } else if (item.saveToProfile) {
      const createdMaster = await createContingentMember(userId, {
        schoolName: cleanSchoolName,
        fullName,
        ttl,
        nisn,
        defaultRole: roleInTeam,
        photoUrl,
      });
      sourceMemberId = createdMaster.id;
    }

    normalizedMembers.push({
      sourceMemberId,
      fullName,
      ttl,
      nisn,
      roleInTeam,
      photoUrl,
    });
  }

  const regCode = `REG-${event.slug.slice(0, 6).toUpperCase().replace(/[^A-Z0-9]/g, '')}-${String(
    Date.now()
  ).slice(-5)}`;

  const created = await prisma.$transaction(
    async (tx) => {
      // Kunci transaksi per event agar slot kuota terakhir tidak terlewati saat dua tim daftar bersamaan
      try {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${event.id}))`;
      } catch {}

      const txLimits =
        event.maxQuota !== undefined && event.registrationDeadline !== undefined
          ? { maxQuota: event.maxQuota, registrationDeadline: event.registrationDeadline }
          : await getEventRegistrationLimits(tx, event.id);
      const txCount = await tx.participant.count({ where: { eventId: event.id } });
      const txCheck = evaluateRegistrationWindow(
        {
          ...event,
          maxQuota: txLimits.maxQuota,
          registrationDeadline: txLimits.registrationDeadline,
        },
        txCount
      );

      if (txCheck.isQuotaFull) {
        throw new Error(
          `Pendaftaran ditutup: Kuota peserta event "${event.name}" sudah penuh (${txCheck.registeredCount}/${txCheck.maxQuota} tim).`
        );
      }
      if (txCheck.isDeadlinePassed) {
        throw new Error(
          `Pendaftaran ditutup: Batas akhir pendaftaran event "${event.name}" telah berakhir.`
        );
      }

      return await tx.participant.create({
        data: {
          eventId: event.id,
          userId,
          teamName: cleanTeamName,
          schoolName: cleanSchoolName,
          category: String(category || 'SMA/SMK/MA').trim(),
          registrationNumber: regCode,
          status: 'DRAFT',
          members: {
            create: normalizedMembers,
          },
        },
        include: {
          event: {
            select: {
              id: true,
              name: true,
              slug: true,
              eventDate: true,
              location: true,
              status: true,
              resultsPublished: true,
            },
          },
          members: { orderBy: { id: 'asc' } },
          documents: true,
        },
      });
    },
    { maxWait: 10000, timeout: 25000 }
  );

  const [, , reqs] = await Promise.all([
    prisma.userEvent.upsert({
      where: {
        userId_eventId_role: {
          userId,
          eventId: event.id,
          role: 'PESERTA',
        },
      },
      create: {
        userId,
        eventId: event.id,
        role: 'PESERTA',
        isActive: true,
      },
      update: {
        isActive: true,
      },
    }),
    prisma.auditLog.create({
      data: {
        eventId: event.id,
        userId,
        action: 'PESERTA_REGISTER_EVENT',
        resource: `Participant:${created.id}`,
        payload: JSON.stringify({
          teamName: cleanTeamName,
          schoolName: cleanSchoolName,
          membersCount: normalizedMembers.length,
        }),
      },
    }),
    prisma.eventDocumentRequirement.findMany({
      where: { eventId: event.id },
      orderBy: { orderIndex: 'asc' },
    }),
  ]);

  return formatRegistration(created, reqs);
}

export async function updateRegistrationTeamAndMembers(userId, participantId, payload = {}) {
  const existing = await prisma.participant.findFirst({
    where: { id: participantId, userId },
    include: { event: true },
  });
  if (!existing) {
    throw new Error('Data pendaftaran tim tidak ditemukan atau bukan milik akun Anda.');
  }

  const updateData = {};
  if (payload.teamName !== undefined) {
    const clean = String(payload.teamName).trim();
    if (!clean) throw new Error('Nama tim tidak boleh kosong.');
    updateData.teamName = clean;
  }
  if (payload.schoolName !== undefined) {
    const clean = String(payload.schoolName).trim();
    if (!clean) throw new Error('Nama sekolah tidak boleh kosong.');
    updateData.schoolName = clean;
  }
  if (payload.category !== undefined) {
    updateData.category = String(payload.category).trim();
  }
  if (payload.status && ['DRAFT', 'SUBMITTED'].includes(payload.status)) {
    updateData.status = payload.status;
  }

  let normalizedMembers = null;
  if (Array.isArray(payload.members)) {
    normalizedMembers = [];
    for (const item of payload.members) {
      const fullName = String(item.fullName || '').trim();
      if (!fullName) continue;
      let sourceMemberId = item.sourceMemberId || null;
      const roleInTeam = String(item.roleInTeam || 'PASUKAN').trim().toUpperCase();
      const ttl = String(item.ttl || '').trim() || null;
      const nisn = String(item.nisn || '').trim() || null;
      const photoUrl = item.photoUrl || null;

      if (!sourceMemberId && item.saveToProfile) {
        const savedMaster = await createContingentMember(userId, {
          schoolName: updateData.schoolName || existing.schoolName,
          fullName,
          ttl,
          nisn,
          defaultRole: roleInTeam,
          photoUrl,
        });
        sourceMemberId = savedMaster.id;
      }

      normalizedMembers.push({
        sourceMemberId,
        fullName,
        roleInTeam,
        ttl,
        nisn,
        photoUrl,
      });
    }
  }

  await prisma.$transaction(
    async (tx) => {
      if (Object.keys(updateData).length > 0) {
        await tx.participant.update({
          where: { id: participantId },
          data: updateData,
        });
      }
      if (normalizedMembers !== null) {
        await tx.participantMember.deleteMany({ where: { participantId } });
        if (normalizedMembers.length > 0) {
          await tx.participantMember.createMany({
            data: normalizedMembers.map((m) => ({ ...m, participantId })),
          });
        }
      }
    },
    { maxWait: 10000, timeout: 25000 }
  );

  return getPesertaRegistrationDetail(userId, participantId);
}

export async function getParticipantOwnershipBrief(userId, participantId) {
  if (!userId || !participantId) return null;
  return prisma.participant.findFirst({
    where: { id: participantId, userId },
    select: { id: true, eventId: true },
  });
}

export async function upsertRegistrationDocument(
  userId,
  participantId,
  payload = {},
  { skipOwnershipCheck = false, fastReturn = false } = {}
) {
  if (!skipOwnershipCheck) {
    const existing = await prisma.participant.findFirst({
      where: { id: participantId, userId },
      select: { id: true },
    });
    if (!existing) {
      throw new Error('Data pendaftaran tidak ditemukan atau bukan milik akun Anda.');
    }
  }

  const { requirementId = null, docType, fileName, fileSize, fileUrl, storagePath } = payload;

  const matchedDoc = await prisma.participantDocument.findFirst({
    where: requirementId
      ? { participantId, requirementId }
      : { participantId, docType },
    select: { id: true, requirementId: true, docType: true, storagePath: true },
  });

  let savedDoc;
  if (matchedDoc) {
    const oldPath = matchedDoc.storagePath;
    savedDoc = await prisma.participantDocument.update({
      where: { id: matchedDoc.id },
      data: {
        requirementId: requirementId || matchedDoc.requirementId,
        docType: docType || matchedDoc.docType,
        fileName,
        fileSize,
        fileUrl,
        storagePath,
        status: 'PENDING',
        rejectionNote: null,
        uploadedAt: new Date(),
      },
    });
    // Hapus file lama di background tanpa memblokir respons upload
    if (oldPath && oldPath !== storagePath) {
      void deletePesertaStorageFile(oldPath);
    }
  } else {
    savedDoc = await prisma.participantDocument.create({
      data: {
        participantId,
        requirementId,
        docType,
        fileName,
        fileSize,
        fileUrl,
        storagePath,
        status: 'PENDING',
      },
    });
  }

  if (fastReturn) {
    return {
      documentId: savedDoc.id,
      requirementId: savedDoc.requirementId,
      docType: savedDoc.docType,
      fileName: savedDoc.fileName,
      fileSize: savedDoc.fileSize,
      fileUrl: savedDoc.fileUrl,
      storagePath: savedDoc.storagePath,
      status: savedDoc.status,
      rejectionNote: savedDoc.rejectionNote || '',
      uploadedAt: savedDoc.uploadedAt,
    };
  }

  return getPesertaRegistrationDetail(userId, participantId);
}

export async function deleteRegistrationDocument(
  userId,
  participantId,
  documentId,
  { fastReturn = false } = {}
) {
  const existing = await prisma.participant.findFirst({
    where: { id: participantId, userId },
    select: { id: true },
  });
  if (!existing) {
    throw new Error('Data pendaftaran tidak ditemukan atau bukan milik akun Anda.');
  }

  const doc = await prisma.participantDocument.findFirst({
    where: { id: documentId, participantId },
    select: { id: true, requirementId: true, storagePath: true },
  });
  if (doc) {
    await prisma.participantDocument.delete({ where: { id: doc.id } });
    if (doc.storagePath) {
      void deletePesertaStorageFile(doc.storagePath);
    }
  }

  if (fastReturn) {
    return { deleted: true, documentId, requirementId: doc?.requirementId || null };
  }

  return getPesertaRegistrationDetail(userId, participantId);
}

const BEST_CATEGORY_LABELS = {
  PBB: 'Best PBB',
  'VARIASI & FORMASI': 'Best Variasi & Formasi',
  DANTON: 'Best Danton',
  'KOSTUM & MAKEUP': 'Best Kostum & Makeup',
  'MAKE UP / KOSTUM': 'Best Kostum & Makeup',
};

function mapCategoryToAwardBucket(cat) {
  const upper = String(cat || 'PBB').toUpperCase().trim();
  if (upper.includes('VARIASI') || upper.includes('FORMASI')) {
    return 'VARIASI & FORMASI';
  }
  if (upper.includes('KOSTUM') || upper.includes('MAKE UP') || upper.includes('MAKEUP')) {
    return 'KOSTUM & MAKEUP';
  }
  if (upper.includes('DANTON')) return 'DANTON';
  if (upper.includes('PBB')) return 'PBB';
  return upper;
}

const LKBB_PREDICATE_TIERS = [
  { name: 'UTAMA', start: 1, end: 3 },
  { name: 'HARAPAN', start: 4, end: 6 },
  { name: 'MADYA', start: 7, end: 9 },
  { name: 'BINA', start: 10, end: 12 },
  { name: 'MULA', start: 13, end: 15 },
  { name: 'PURWA', start: 16, end: 18 },
  { name: 'CARAKA', start: 19, end: 21 },
  { name: 'POTENSIAL', start: 22, end: 24 },
  { name: 'PERINTIS', start: 25, end: 27 },
];

export function getLkbbPredicateTitle(rank) {
  const n = Number(rank);
  if (!n || n < 1) return `PERINGKAT ${rank || '-'}`;
  const tier = LKBB_PREDICATE_TIERS.find((t) => n >= t.start && n <= t.end);
  if (!tier) return `PERINGKAT ${n}`;
  return `JUARA ${tier.name} ${n - tier.start + 1}`;
}

export function normalizeJudgeSpecialtyList(specialtiesRaw, fallbackText = '') {
  let rawList = [];
  if (Array.isArray(specialtiesRaw)) {
    rawList = specialtiesRaw;
  } else if (typeof specialtiesRaw === 'string' && specialtiesRaw.trim()) {
    try {
      const parsed = JSON.parse(specialtiesRaw);
      if (Array.isArray(parsed)) rawList = parsed;
      else rawList = specialtiesRaw.split(/[,+]/);
    } catch {
      rawList = specialtiesRaw.split(/[,+]/);
    }
  }
  if (rawList.length === 0 && fallbackText) {
    rawList = String(fallbackText).split(/[,+]/);
  }

  const normalized = [];
  for (const item of rawList) {
    const lower = String(item || '').trim().toLowerCase();
    if (!lower) continue;
    if (lower.includes('variasi') && lower.includes('formasi')) {
      if (!normalized.includes('Variasi')) normalized.push('Variasi');
      if (!normalized.includes('Formasi')) normalized.push('Formasi');
      continue;
    }
    let short = '';
    if (lower.includes('pbb')) short = 'PBB';
    else if (lower.includes('variasi')) short = 'Variasi';
    else if (lower.includes('formasi')) short = 'Formasi';
    else if (lower.includes('danton') || lower.includes('komandan')) short = 'Danton';
    else if (lower.includes('kostum') || lower.includes('make up') || lower.includes('makeup') || lower.includes('kerapihan')) short = 'Kostum & Makeup';
    else if (!lower.includes('ketua') && !lower.includes('anggota') && !lower.includes('dewan juri')) {
      short = String(item).trim();
    }
    if (short && !normalized.includes(short)) {
      normalized.push(short);
    }
  }
  return normalized;
}

export function formatJudgeSpecialtyHeader(specialtiesRaw, judgeName = 'Dewan Juri', fallbackRole = '') {
  const specs = normalizeJudgeSpecialtyList(specialtiesRaw, fallbackRole);
  const cleanName = String(judgeName || 'Dewan Juri').trim();
  if (specs.length > 0) {
    return `Juri ${specs.join(' + ')} : ${cleanName}`;
  }
  return `Juri : ${cleanName}`;
}

function buildDp4PerformanceTimer(journeys = [], stageOrder = null) {
  const dp4List = (journeys || []).filter((j) => {
    const code = String(j.decisionPoint?.code || j.dpCode || '').toUpperCase();
    if (code === 'STAGE_PERFORMANCE') return true;
    if (stageOrder != null) return j.decisionPoint?.orderIndex === stageOrder;
    return j.decisionPoint?.orderIndex === 4;
  });
  const latest = dp4List[dp4List.length - 1] || null;
  if (!latest) return null;

  const startedAt = latest.startedAt || null;
  const completedAt = latest.completedAt || null;
  const durationSeconds =
    startedAt && completedAt
      ? Math.max(0, Math.round((new Date(completedAt).getTime() - new Date(startedAt).getTime()) / 1000))
      : null;

  let status = 'IDLE';
  if (latest.status === 'IN_PROGRESS') {
    if (startedAt && completedAt) status = 'STOPPED';
    else if (startedAt) status = 'RUNNING';
    else status = 'IDLE';
  } else {
    status = startedAt && completedAt ? 'COMPLETED' : 'IDLE';
  }

  return {
    status,
    startedAt,
    completedAt,
    durationSeconds,
  };
}

async function fetchRawEventPenaltyConfig(eventId) {
  if (!eventId) return null;
  try {
    const rows = await prisma.$queryRaw`SELECT "penaltyConfigJson" FROM "Event" WHERE id = ${eventId} LIMIT 1`;
    return rows?.[0]?.penaltyConfigJson ?? null;
  } catch (err) {
    console.warn('[RAW EVENT PENALTY CONFIG WARN]', err?.message);
    return null;
  }
}

async function fetchRawParticipantPenaltyMap(eventId) {
  const map = new Map();
  if (!eventId) return map;
  try {
    const rows = await prisma.$queryRaw`SELECT id, "penaltyJson", "penaltyPoints" FROM "Participant" WHERE "eventId" = ${eventId}`;
    for (const r of rows || []) {
      map.set(r.id, {
        penaltyJson: r.penaltyJson ?? null,
        penaltyPoints: Number(r.penaltyPoints) || 0,
      });
    }
  } catch (err) {
    console.warn('[RAW PARTICIPANT PENALTY WARN]', err?.message);
  }
  return map;
}

export async function getPesertaResultsData(userId, participantId = null) {
  await purgeExpiredVoiceNotes({ participantId });

  const targetParticipant = await prisma.participant.findFirst({
    where: participantId ? { id: participantId, userId } : { userId },
    include: {
      event: {
        select: {
          id: true,
          name: true,
          slug: true,
          eventDate: true,
          location: true,
          status: true,
          resultsPublished: true,
          decisionPoints: {
            orderBy: { orderIndex: 'asc' },
            select: { orderIndex: true, code: true },
          },
        },
      },
      journeys: {
        include: {
          decisionPoint: {
            select: { orderIndex: true, code: true },
          },
        },
        orderBy: { enteredAt: 'asc' },
      },
      scores: {
        include: {
          criterion: {
            select: {
              id: true,
              name: true,
              category: true,
              orderIndex: true,
              maxScore: true,
              weight: true,
            },
          },
          judge: {
            select: {
              id: true,
              fullName: true,
              email: true,
            },
          },
        },
      },
      feedbacks: {
        where: { status: 'SENT' },
        include: {
          judge: {
            select: {
              id: true,
              fullName: true,
              email: true,
            },
          },
        },
        orderBy: [{ sentAt: 'desc' }, { createdAt: 'desc' }],
      },
    },
    orderBy: { createdAt: 'desc' },
  });

  if (!targetParticipant) {
    return null;
  }

  const event = targetParticipant.event;
  const eventId = targetParticipant.eventId;
  const isPublished = Boolean(
    event?.resultsPublished || event?.status === 'PUBLISHED' || event?.status === 'ARCHIVED'
  );

  // Ambil metadata Dewan Juri di event ini untuk melengkapi jabatan & instansi pada feedback/skor
  const judgeAssignments = await prisma.userEvent.findMany({
    where: { eventId, role: 'JURI' },
    select: {
      userId: true,
      judgeRole: true,
      judgeInstitution: true,
      judgeSpecialties: true,
    },
  });
  const judgeMetaMap = new Map(judgeAssignments.map((ja) => [ja.userId, ja]));

  // Format daftar evaluasi & rekaman suara resmi (hanya status SENT sesuai PRD 6.6)
  // Terapkan kebijakan retensi 7 hari: hapus/sembunyikan audio yang melewati 7 hari sejak dipublikasikan.
  const expiredUnpurged = (targetParticipant.feedbacks || []).some((fb) => {
    if (!fb.audioStorageUrl) return false;
    return getVoiceNoteRetentionMeta(fb).isAudioExpired;
  });
  if (expiredUnpurged) {
    await purgeExpiredVoiceNotes({ participantId: targetParticipant.id, force: true });
  }

  const feedbacks = (targetParticipant.feedbacks || []).map((fb) => {
    const meta = judgeMetaMap.get(fb.judgeId);
    const judgeName = fb.judge?.fullName || fb.judge?.email || 'Dewan Juri';
    const judgeSpecialties = normalizeJudgeSpecialtyList(meta?.judgeSpecialties, meta?.judgeRole || '');
    const judgeDisplayHeader = formatJudgeSpecialtyHeader(meta?.judgeSpecialties, judgeName, meta?.judgeRole || '');
    const retention = getVoiceNoteRetentionMeta(fb);
    const activeAudioUrl = retention.isAudioAvailable ? fb.audioStorageUrl : null;
    const audioDownloadUrl = activeAudioUrl
      ? buildVoiceNoteDownloadUrl(
          activeAudioUrl,
          `VoiceNote_${targetParticipant.teamName || 'Tim'}_${judgeName}`
        )
      : null;

    return {
      id: fb.id,
      judgeId: fb.judgeId,
      judgeName,
      judgeRole: meta?.judgeRole || 'Dewan Juri',
      judgeInstitution: meta?.judgeInstitution || '',
      judgeSpecialties,
      judgeDisplayHeader,
      audioStorageUrl: activeAudioUrl,
      audioDownloadUrl,
      audioExpiresAt: retention.audioExpiresAt,
      audioDeletedAt: retention.audioDeletedAt || (retention.isAudioExpired ? new Date().toISOString() : null),
      audioExpired: retention.isAudioExpired,
      audioRemainingDays: retention.remainingDays,
      audioRemainingHours: retention.remainingHours,
      audioRetentionDays: retention.retentionDays,
      refinedText: fb.refinedText || fb.rawTranscript || '',
      sentAt: fb.sentAt || fb.createdAt,
    };
  });

  const scoredJudgeIds = new Set((targetParticipant.scores || []).map((s) => s.judgeId));
  const isScored = scoredJudgeIds.size > 0;
  const eventDps = event?.decisionPoints || [];
  const stageDp =
    eventDps.find((d) => String(d.code || '').toUpperCase() === 'STAGE_PERFORMANCE') ||
    eventDps[eventDps.length - 1] ||
    null;
  const stageOrder = stageDp?.orderIndex || null;
  const performanceTimer = buildDp4PerformanceTimer(targetParticipant.journeys || [], stageOrder);

  const basePayload = {
    event: {
      id: event?.id || eventId,
      name: event?.name || 'Event LKBB',
      slug: event?.slug || '',
      eventDate: event?.eventDate || null,
      location: event?.location || '',
      status: event?.status || 'REGISTRATION_OPEN',
      resultsPublished: Boolean(event?.resultsPublished),
    },
    participant: {
      id: targetParticipant.id,
      teamName: targetParticipant.teamName,
      schoolName: targetParticipant.schoolName,
      category: targetParticipant.category,
      registrationNumber: targetParticipant.registrationNumber,
      queueNumber: targetParticipant.queueNumber,
      status: targetParticipant.status,
    },
    isPublished,
    isScored,
    judgesCountScored: scoredJudgeIds.size,
    performanceTimer,
    feedbacks,
  };

  // Jika Admin Panitia belum mempublikasikan hasil akhir, lindungi klasemen & peringkat agar tidak bocor
  if (!isPublished) {
    return {
      ...basePayload,
      summary: null,
      categories: [],
      detailedScores: [],
      leaderboard: [],
    };
  }

  // Ambil seluruh peserta & skor di event ini untuk menghitung klasemen & gelar Best Category nyata
  const [rawPenaltyConfigJson, rawPenaltyMap, allCriteria, allParticipants] = await Promise.all([
    fetchRawEventPenaltyConfig(eventId),
    fetchRawParticipantPenaltyMap(eventId),
    prisma.scoringCriterion.findMany({
      where: { eventId, isActive: true },
      orderBy: { orderIndex: 'asc' },
    }),
    prisma.participant.findMany({
      where: { eventId },
      include: {
        journeys: {
          include: {
            decisionPoint: { select: { orderIndex: true, code: true } },
          },
          orderBy: { enteredAt: 'asc' },
        },
        scores: {
          include: {
            criterion: {
              select: { id: true, category: true, weight: true, maxScore: true },
            },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    }),
  ]);
  const eventPenaltyConfig = normalizeEventPenaltyConfig(rawPenaltyConfigJson);

  const categoriesSet = new Set();
  const awardCategoriesSet = new Set();
  for (const c of allCriteria) {
    if (c.category) {
      categoriesSet.add(c.category);
      awardCategoriesSet.add(mapCategoryToAwardBucket(c.category));
    }
  }
  for (const p of allParticipants) {
    for (const s of p.scores || []) {
      if (s.criterion?.category) {
        categoriesSet.add(s.criterion.category);
        awardCategoriesSet.add(mapCategoryToAwardBucket(s.criterion.category));
      }
    }
  }
  const categories = [...categoriesSet];
  const awardCategories = [...awardCategoriesSet];

  // Hitung skor total (dikurangi akumulasi penalti) & skor per kategori untuk tiap tim
  const rankedRows = allParticipants
    .map((p) => {
      const catScores = {};
      for (const cat of categories) catScores[cat] = 0;
      const awardCatScores = {};
      for (const ac of awardCategories) awardCatScores[ac] = 0;

      let computedTotal = 0;
      const teamJudgeSet = new Set();
      for (const s of p.scores || []) {
        const val = (Number(s.scoreValue) || 0) * (Number(s.criterion?.weight) || 1);
        computedTotal += val;
        const cat = s.criterion?.category || 'PBB';
        catScores[cat] = (catScores[cat] || 0) + val;
        const awardBucket = mapCategoryToAwardBucket(cat);
        awardCatScores[awardBucket] = (awardCatScores[awardBucket] || 0) + val;
        teamJudgeSet.add(s.judgeId);
      }

      const timer = buildDp4PerformanceTimer(p.journeys || [], stageOrder);
      const rawPenalty = rawPenaltyMap.get(p.id)?.penaltyJson ?? null;
      const penaltySummary = computeParticipantPenaltySummary({
        durationSeconds: timer?.durationSeconds ?? null,
        eventPenaltyConfig,
        participantPenaltyRaw: rawPenalty,
      });

      const hasScores = (p.scores || []).length > 0 || p.totalScore != null;
      const grossTotal =
        (p.scores || []).length > 0
          ? Number(computedTotal.toFixed(2))
          : p.totalScore != null
          ? Number(Number(p.totalScore).toFixed(2))
          : 0;
      const netTotal = Number((grossTotal - (penaltySummary.totalPenalty || 0)).toFixed(2));

      return {
        participantId: p.id,
        teamName: p.teamName,
        schoolName: p.schoolName,
        category: p.category,
        queueNumber: p.queueNumber,
        grossTotalScore: grossTotal,
        penaltyPoints: penaltySummary.totalPenalty,
        penaltySummary,
        totalScore: netTotal,
        judgesScored: teamJudgeSet.size,
        hasScores,
        categoryScores: Object.fromEntries(
          Object.entries(catScores).map(([k, v]) => [k, Number(v.toFixed(2))])
        ),
        awardCategoryScores: Object.fromEntries(
          Object.entries(awardCatScores).map(([k, v]) => [k, Number(v.toFixed(2))])
        ),
        isCurrentTeam: p.id === targetParticipant.id,
      };
    })
    .filter((r) => r.hasScores)
    .sort((a, b) => b.totalScore - a.totalScore)
    .map((r, idx) => ({ ...r, rank: idx + 1 }));

  // Hitung gelar kejuaraan (Juara Umum 1–3 + Best Category di mana Variasi & Formasi digabung)
  const myRow = rankedRows.find((r) => r.participantId === targetParticipant.id) || null;
  const achievements = [];
  if (myRow) {
    if (myRow.rank === 1) achievements.push('Juara Umum 1');
    else if (myRow.rank === 2) achievements.push('Juara Umum 2');
    else if (myRow.rank === 3) achievements.push('Juara Umum 3');

    for (const ac of awardCategories) {
      const topInCat = [...rankedRows]
        .filter((r) => (r.awardCategoryScores[ac] || 0) > 0)
        .sort((a, b) => (b.awardCategoryScores[ac] || 0) - (a.awardCategoryScores[ac] || 0));
      if (topInCat[0]?.participantId === targetParticipant.id) {
        achievements.push(BEST_CATEGORY_LABELS[ac] || `Best ${ac}`);
      }
    }
  }

  // Susun rincian nilai per aba-aba milik tim ini
  const scoreMapByCriterion = new Map();
  for (const s of targetParticipant.scores || []) {
    const cid = s.criterionId;
    if (!scoreMapByCriterion.has(cid)) {
      scoreMapByCriterion.set(cid, {
        criterionId: cid,
        name: s.criterion?.name || 'Aba-Aba',
        category: s.criterion?.category || 'PBB',
        orderIndex: s.criterion?.orderIndex ?? 999,
        weight: Number(s.criterion?.weight) || 1,
        maxScore: Number(s.criterion?.maxScore) || 100,
        judgeScores: [],
        subtotal: 0,
      });
    }
    const entry = scoreMapByCriterion.get(cid);
    const weighted = (Number(s.scoreValue) || 0) * entry.weight;
    entry.judgeScores.push({
      judgeId: s.judgeId,
      judgeName: s.judge?.fullName || 'Dewan Juri',
      scoreValue: Number(s.scoreValue) || 0,
    });
    entry.subtotal = Number((entry.subtotal + weighted).toFixed(2));
  }

  const detailedScores = [...scoreMapByCriterion.values()].sort(
    (a, b) => a.orderIndex - b.orderIndex
  );

  // Breakdown per aspek tetap memisah VARIASI & FORMASI agar peserta tahu kekurangan tiap aspek
  const categoryBreakdown = categories.map((cat) => {
    const score = myRow?.categoryScores?.[cat] ?? 0;
    const catRanking = [...rankedRows]
      .filter((r) => (r.categoryScores[cat] || 0) > 0)
      .sort((a, b) => (b.categoryScores[cat] || 0) - (a.categoryScores[cat] || 0));
    const catRankIdx = catRanking.findIndex((r) => r.participantId === targetParticipant.id);
    return {
      category: cat,
      score,
      rank: catRankIdx >= 0 ? catRankIdx + 1 : null,
      totalTeamsInCategory: catRanking.length,
    };
  });

  return {
    ...basePayload,
    categories,
    awardCategories,
    summary: myRow
      ? {
          rank: myRow.rank,
          totalRankedTeams: rankedRows.length,
          grossTotalScore: myRow.grossTotalScore,
          penaltyPoints: myRow.penaltyPoints,
          penaltySummary: myRow.penaltySummary,
          totalScore: myRow.totalScore,
          achievements,
          categoryBreakdown,
        }
      : {
          rank: null,
          totalRankedTeams: rankedRows.length,
          grossTotalScore: 0,
          penaltyPoints: 0,
          penaltySummary: null,
          totalScore: 0,
          achievements: [],
          categoryBreakdown,
        },
    detailedScores,
    leaderboard: rankedRows,
  };
}

/**
 * Daftar kontingen peserta nyata dari database untuk Admin Panitia per eventId.
 */
export async function getPanitiaParticipantsList(eventIdentifier) {
  const event = await prisma.event.findFirst({
    where: { OR: [{ id: eventIdentifier }, { slug: eventIdentifier }] },
    select: { id: true, name: true, slug: true, eventDate: true, location: true, status: true },
  });

  if (!event) {
    return { event: null, participants: [] };
  }

  const [participants, requirements] = await Promise.all([
    prisma.participant.findMany({
      where: { eventId: event.id },
      include: {
        user: {
          select: {
            id: true,
            fullName: true,
            email: true,
            phone: true,
            contingentProfile: {
              select: {
                coachName: true,
                officialPhone: true,
              },
            },
          },
        },
        members: { orderBy: { id: 'asc' } },
        documents: { orderBy: { uploadedAt: 'desc' } },
      },
      orderBy: [{ queueNumber: 'asc' }, { createdAt: 'desc' }],
    }),
    prisma.eventDocumentRequirement.findMany({
      where: { eventId: event.id },
      orderBy: { orderIndex: 'asc' },
    }),
  ]);

  const formatted = participants.map((p) => {
    const docChecklist = buildDocumentChecklist(requirements, p.documents);
    const uploadedCount = docChecklist.filter((d) => d.status !== 'EMPTY').length;
    const verifiedCount = docChecklist.filter((d) => d.status === 'VERIFIED').length;
    const rejectedCount = docChecklist.filter((d) => d.status === 'REJECTED').length;

    return {
      id: p.id,
      eventId: p.eventId,
      registrationNumber: p.registrationNumber || `REG-${p.id.slice(0, 6).toUpperCase()}`,
      teamName: p.teamName,
      schoolName: p.schoolName,
      category: p.category,
      queueNumber: p.queueNumber,
      performanceTime: p.performanceTime,
      status: p.status,
      revisionNotes: p.revisionNotes || '',
      totalScore: p.totalScore,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
      official: {
        name: p.user?.contingentProfile?.coachName || p.user?.fullName || 'Official Kontingen',
        email: p.user?.email || '',
        phone: p.user?.contingentProfile?.officialPhone || p.user?.phone || '',
      },
      membersCount: p.members?.length || 0,
      members: (p.members || []).map((m) => ({
        id: m.id,
        fullName: m.fullName,
        roleInTeam: m.roleInTeam || 'PASUKAN',
        ttl: m.ttl || '',
        nisn: m.nisn || '',
        photoUrl: m.photoUrl || null,
      })),
      documents: docChecklist,
      docsSummary: {
        total: docChecklist.length,
        uploaded: uploadedCount,
        verified: verifiedCount,
        rejected: rejectedCount,
      },
    };
  });

  return { event, participants: formatted };
}

/**
 * Verifikasi berkas, catatan revisi, status kontingen, serta nomor urut & jam tampil oleh Admin Panitia.
 */
export async function updatePanitiaParticipantVerification(
  eventIdentifier,
  participantId,
  payload = {},
  actorUserId = null
) {
  const existing = await prisma.participant.findUnique({
    where: { id: participantId },
    include: {
      event: { select: { id: true, name: true, slug: true, eventDate: true } },
    },
  });

  if (!existing) {
    throw new Error('Data kontingen peserta tidak ditemukan.');
  }

  if (
    eventIdentifier &&
    existing.eventId !== eventIdentifier &&
    existing.event?.slug !== eventIdentifier
  ) {
    throw new Error('Kontingen ini tidak terdaftar pada event yang dipilih.');
  }

  const updateData = {};

  if (payload.status !== undefined) {
    const allowed = ['DRAFT', 'SUBMITTED', 'REVISION_REQUIRED', 'VALIDATED', 'SCHEDULED'];
    if (!allowed.includes(payload.status)) {
      throw new Error(`Status peserta tidak valid: ${payload.status}`);
    }
    updateData.status = payload.status;
  }

  if (payload.revisionNotes !== undefined) {
    updateData.revisionNotes = String(payload.revisionNotes || '').trim() || null;
  }

  if (payload.queueNumber !== undefined) {
    if (payload.queueNumber === null || payload.queueNumber === '') {
      updateData.queueNumber = null;
    } else {
      const parsedNum = Number(payload.queueNumber);
      if (!Number.isInteger(parsedNum) || parsedNum <= 0) {
        throw new Error('Nomor urut tampil harus berupa bilangan bulat positif.');
      }
      // Cek konflik nomor urut dengan tim lain pada event yang sama
      const conflict = await prisma.participant.findFirst({
        where: {
          eventId: existing.eventId,
          queueNumber: parsedNum,
          NOT: { id: existing.id },
        },
        select: { teamName: true, schoolName: true },
      });
      if (conflict) {
        throw new Error(
          `Nomor urut #${String(parsedNum).padStart(2, '0')} sudah dipakai oleh ${conflict.teamName} (${conflict.schoolName}).`
        );
      }
      updateData.queueNumber = parsedNum;
      // Jika tim sudah VALIDATED dan diberi nomor urut, otomatis naik ke SCHEDULED bila status tidak ditentukan eksplisit
      if (!updateData.status && existing.status === 'VALIDATED') {
        updateData.status = 'SCHEDULED';
      }
    }
  }

  if (payload.performanceTime !== undefined) {
    if (!payload.performanceTime) {
      updateData.performanceTime = null;
    } else if (/^\d{1,2}:\d{2}$/.test(String(payload.performanceTime).trim())) {
      // Format jam "HH:mm" digabung dengan tanggal event
      const [hh, mm] = String(payload.performanceTime).trim().split(':').map(Number);
      const baseDate = existing.event?.eventDate ? new Date(existing.event.eventDate) : new Date();
      baseDate.setHours(hh, mm, 0, 0);
      updateData.performanceTime = baseDate;
    } else {
      const parsedDate = new Date(payload.performanceTime);
      if (!Number.isNaN(parsedDate.getTime())) {
        updateData.performanceTime = parsedDate;
      }
    }
  }

  const docUpdates = Array.isArray(payload.documentUpdates) ? payload.documentUpdates : [];

  await prisma.$transaction(
    async (tx) => {
      if (Object.keys(updateData).length > 0) {
        await tx.participant.update({
          where: { id: existing.id },
          data: updateData,
        });
        // Jika status diturunkan kembali ke revisi/draft, bersihkan sisa journey DP yang belum selesai
        if (updateData.status === 'REVISION_REQUIRED' || updateData.status === 'DRAFT') {
          await tx.participantJourney.deleteMany({
            where: { participantId: existing.id, status: 'IN_PROGRESS' },
          });
        }
      }

      for (const du of docUpdates) {
        if (!du?.documentId) continue;
        const mappedStatus =
          du.status === 'VERIFIED' || du.status === 'APPROVED'
            ? 'APPROVED'
            : du.status === 'REJECTED' || du.status === 'REVISION'
            ? 'REJECTED'
            : 'PENDING';
        await tx.participantDocument.updateMany({
          where: { id: du.documentId, participantId: existing.id },
          data: {
            status: mappedStatus,
            rejectionNote:
              mappedStatus === 'REJECTED'
                ? String(du.rejectionNote || '').trim() || 'Mohon perbaiki berkas ini.'
                : null,
          },
        });
      }

      await tx.auditLog.create({
        data: {
          eventId: existing.eventId,
          userId: actorUserId,
          action: 'PANITIA_VERIFY_PARTICIPANT',
          resource: `Participant:${existing.id}`,
          payload: JSON.stringify({
            status: updateData.status,
            queueNumber: updateData.queueNumber,
            docUpdatesCount: docUpdates.length,
          }),
        },
      });
    },
    { maxWait: 10000, timeout: 25000 }
  );

  // Kirim notifikasi Web Push ke HP peserta jika panitia meminta revisi atau meloloskan validasi
  if (existing.userId && (updateData.status === 'REVISION_REQUIRED' || updateData.status === 'VALIDATED')) {
    const evName = existing.event?.name || 'Event KOMPAS';
    const isRev = updateData.status === 'REVISION_REQUIRED';
    void sendPushToUser(existing.userId, {
      title: isRev
        ? `Revisi Berkas Diperlukan — ${existing.teamName}`
        : `Berkas Tervalidasi — ${existing.teamName}`,
      body: isRev
        ? `Admin Panitia ${evName} meminta perbaikan berkas. Cek catatan revisi di menu Data Tim & Berkas.`
        : `Selamat! Seluruh berkas tim Anda pada ${evName} telah tervalidasi dan siap masuk antrean DP 1.`,
      tag: `kompas-verify-${existing.id}-${updateData.status}`,
      url: '/dashboard',
      participantId: existing.id,
      teamName: existing.teamName,
      eventName: evName,
    }).catch(() => {});
  }

  const refreshed = await getPanitiaParticipantsList(existing.eventId);
  return refreshed.participants.find((p) => p.id === existing.id) || null;
}

const VALIDATED_DP_STATUSES = [
  'VALIDATED',
  'SCHEDULED',
  'SCORED',
  'FEEDBACK_GENERATED',
  'FINALIZED',
];

const DEFAULT_DP_STEPS = [
  {
    orderIndex: 1,
    code: 'DOC_CHECK',
    shortName: 'DP 1',
    label: 'Cek Dokumen',
    name: 'DP 1 - Pengecekan Dokumen & Berkas',
    instruction: 'Segera menuju Pos DP 1 bersama komandan peleton & berkas fisik yang diperlukan.',
  },
  {
    orderIndex: 2,
    code: 'PHOTOSHOOT',
    shortName: 'DP 2',
    label: 'Photoshoot',
    name: 'DP 2 - Photoshoot Resmi Pasukan',
    instruction: 'Pasukan berada di studio foto resmi. Rapikan atribut dan ikuti arahan petugas foto.',
  },
  {
    orderIndex: 3,
    code: 'FINAL_PREP',
    shortName: 'DP 3',
    label: 'Persiapan',
    name: 'DP 3 - Persiapan Terakhir & Pemanasan',
    instruction: 'Lakukan pemanasan ringan dan cek formasi sebelum dipanggil masuk ke Arena Utama.',
  },
  {
    orderIndex: 4,
    code: 'STAGE_PERFORMANCE',
    shortName: 'DP 4',
    label: 'Arena Utama',
    name: 'DP 4 - Penampilan Lapangan Utama',
    instruction: 'Pasukan sedang berada di Arena Utama. Tampilkan performa terbaik di hadapan Dewan Juri.',
  },
];

/**
 * Mengambil posisi live DP 1–4 untuk 1 pendaftaran tim milik peserta,
 * beserta informasi tim yang sedang aktif di DP 1 & DP 4 pada event yang sama.
 */
export async function getPesertaLiveDPStatus(userId, participantId = null) {
  const participant = await prisma.participant.findFirst({
    where: participantId ? { id: participantId, userId } : { userId },
    include: {
      event: {
        select: {
          id: true,
          name: true,
          slug: true,
          eventDate: true,
          location: true,
        },
      },
      journeys: {
        include: {
          decisionPoint: {
            select: {
              id: true,
              orderIndex: true,
              code: true,
              name: true,
            },
          },
        },
        orderBy: { enteredAt: 'asc' },
      },
    },
    orderBy: { createdAt: 'desc' },
  });

  if (!participant) {
    return null;
  }

  const [eventDps, activeEventJourneys] = await Promise.all([
    prisma.decisionPoint.findMany({
      where: { eventId: participant.eventId },
      orderBy: { orderIndex: 'asc' },
    }),
    prisma.participantJourney.findMany({
      where: {
        status: 'IN_PROGRESS',
        participant: { eventId: participant.eventId },
      },
      include: {
        decisionPoint: {
          select: { orderIndex: true, code: true, name: true },
        },
        participant: {
          select: { id: true, teamName: true, schoolName: true, queueNumber: true },
        },
      },
    }),
  ]);

  const isQualified = VALIDATED_DP_STATUSES.includes(participant.status);
  const activeDps = eventDps.length > 0 ? eventDps : DEFAULT_DP_STEPS;
  const stageDp =
    activeDps.find((d) => String(d.code || '').toUpperCase() === 'STAGE_PERFORMANCE') ||
    activeDps[activeDps.length - 1] ||
    null;
  const maxOrder = activeDps[activeDps.length - 1]?.orderIndex || 4;
  const stageOrder = stageDp?.orderIndex || maxOrder || 4;
  const dpByOrder = new Map(activeDps.map((dp) => [dp.orderIndex, dp]));
  const journeys = isQualified ? participant.journeys || [] : [];
  const activeJourney = journeys.find((j) => j.status === 'IN_PROGRESS') || null;
  const completedOrders = new Set(
    journeys
      .filter((j) => j.status === 'COMPLETED' && j.decisionPoint?.orderIndex)
      .map((j) => j.decisionPoint.orderIndex)
  );
  const completedDp4 = completedOrders.has(stageOrder) || completedOrders.has(maxOrder);

  let currentPos = null;
  if (activeJourney?.decisionPoint?.orderIndex) {
    currentPos = activeJourney.decisionPoint.orderIndex;
  } else if (completedDp4) {
    currentPos = 'FINISHED';
  }

  const getStepMeta = (dpOrOrder) => {
    const dpObj = typeof dpOrOrder === 'object' ? dpOrOrder : dpByOrder.get(dpOrOrder);
    const orderIdx = dpObj?.orderIndex || (typeof dpOrOrder === 'number' ? dpOrOrder : 1);
    const codeUpper = String(dpObj?.code || '').toUpperCase();
    const defByCode =
      DEFAULT_DP_STEPS.find((s) => codeUpper && s.code === codeUpper) ||
      DEFAULT_DP_STEPS.find((s) => s.orderIndex === orderIdx) ||
      null;
    const strippedName = String(dpObj?.name || '')
      .replace(/^DP\s*\d+\s*[-—:]\s*/i, '')
      .trim();
    const label =
      defByCode?.label ||
      (strippedName ? strippedName.split(/\s+/).slice(0, 2).join(' ') : `Pos ${orderIdx}`);
    return {
      orderIndex: orderIdx,
      code: dpObj?.code || defByCode?.code || `DP_${orderIdx}`,
      shortName: `DP ${orderIdx}`,
      label,
      name: dpObj?.name || defByCode?.name || `DP ${orderIdx}`,
      instruction: defByCode?.instruction || dpObj?.sop || 'Ikuti arahan petugas pos di lokasi.',
    };
  };

  const activeStepMeta =
    typeof currentPos === 'number' ? getStepMeta(activeJourney?.decisionPoint || currentPos) : null;

  const isActiveStage = Boolean(
    activeJourney?.decisionPoint &&
      (activeJourney.decisionPoint.orderIndex === stageOrder ||
        String(activeJourney.decisionPoint.code || '').toUpperCase() === 'STAGE_PERFORMANCE')
  );

  const activeDp = activeJourney
    ? {
        orderIndex: activeJourney.decisionPoint?.orderIndex || currentPos,
        code: activeJourney.decisionPoint?.code || activeStepMeta?.code || '',
        name: activeJourney.decisionPoint?.name || activeStepMeta?.name || `DP ${currentPos}`,
        shortName: activeStepMeta?.shortName || `DP ${currentPos}`,
        label: activeStepMeta?.label || `Pos ${currentPos}`,
        instruction: activeStepMeta?.instruction || 'Ikuti arahan petugas pos di lokasi.',
        enteredAt: activeJourney.enteredAt,
        startedAt: activeJourney.startedAt,
        dp4ScoringOpen: isActiveStage,
      }
    : null;

  const steps = activeDps.map((dpItem) => {
    const meta = getStepMeta(dpItem);
    const matchingJourneys = journeys.filter((j) => j.decisionPoint?.orderIndex === meta.orderIndex);
    const latestJourney = matchingJourneys[matchingJourneys.length - 1] || null;

    let stepStatus = 'UPCOMING';
    if (currentPos === 'FINISHED') {
      stepStatus = 'COMPLETED';
    } else if (typeof currentPos === 'number') {
      if (meta.orderIndex < currentPos || completedOrders.has(meta.orderIndex)) {
        stepStatus = 'COMPLETED';
      } else if (meta.orderIndex === currentPos) {
        stepStatus = 'ACTIVE';
      }
    } else if (completedOrders.has(meta.orderIndex)) {
      stepStatus = 'COMPLETED';
    }

    return {
      orderIndex: meta.orderIndex,
      code: meta.code,
      shortName: meta.shortName,
      label: meta.label,
      name: meta.name,
      instruction: meta.instruction,
      status: stepStatus,
      enteredAt: latestJourney?.enteredAt || null,
      completedAt: latestJourney?.completedAt || null,
    };
  });

  const formatOtherTeam = (journey) => {
    if (!journey?.participant) return null;
    return {
      participantId: journey.participant.id,
      teamName: journey.participant.teamName,
      schoolName: journey.participant.schoolName,
      queueNumber:
        journey.participant.queueNumber != null
          ? String(journey.participant.queueNumber).padStart(2, '0')
          : null,
      isSelf: journey.participant.id === participant.id,
      enteredAt: journey.enteredAt,
    };
  };

  const pos1Journey = activeEventJourneys.find((j) => j.decisionPoint?.orderIndex === 1) || null;
  const pos4Journey =
    activeEventJourneys.find(
      (j) =>
        j.decisionPoint?.orderIndex === stageOrder ||
        String(j.decisionPoint?.code || '').toUpperCase() === 'STAGE_PERFORMANCE'
    ) || null;
  const performanceTimer = buildDp4PerformanceTimer(journeys, stageOrder);

  return {
    participantId: participant.id,
    eventId: participant.eventId,
    eventName: participant.event?.name || '',
    teamName: participant.teamName,
    schoolName: participant.schoolName,
    queueNumber: participant.queueNumber,
    participantStatus: participant.status,
    isQualifiedForDP: VALIDATED_DP_STATUSES.includes(participant.status),
    totalDps: activeDps.length,
    stageDpOrder: stageOrder,
    currentPos, // null | 1..N | 'FINISHED'
    callEventKey: activeJourney
      ? `${participant.id}:${activeJourney.decisionPoint?.orderIndex || currentPos}:${new Date(
          activeJourney.enteredAt
        ).getTime()}`
      : null,
    activeDp,
    performanceTimer,
    steps,
    currentlyInPos1: formatOtherTeam(pos1Journey),
    currentlyInPos4: formatOtherTeam(pos4Journey),
    journeys: journeys.map((j) => ({
      id: j.id,
      dpOrder: j.decisionPoint?.orderIndex || null,
      dpCode: j.decisionPoint?.code || '',
      dpName: j.decisionPoint?.name || '',
      status: j.status,
      enteredAt: j.enteredAt,
      startedAt: j.startedAt,
      completedAt: j.completedAt,
    })),
    syncedAt: new Date().toISOString(),
  };
}

/**
 * Notifikasi terpadu untuk lonceng Topbar Peserta:
 * 1. Evaluasi & rekaman suara Dewan Juri masuk (status SENT)
 * 2. Pengumuman hasil resmi dipublikasikan Admin Panitia
 * 3. Panggilan masuk Pos DP 1 terbaru
 */
export async function getPesertaNotifications(userId) {
  const participants = await prisma.participant.findMany({
    where: { userId },
    include: {
      event: {
        select: {
          id: true,
          name: true,
          slug: true,
          status: true,
          resultsPublished: true,
          updatedAt: true,
        },
      },
      feedbacks: {
        where: { status: 'SENT' },
        include: {
          judge: {
            select: { id: true, fullName: true, email: true },
          },
        },
        orderBy: [{ sentAt: 'desc' }, { createdAt: 'desc' }],
        take: 25,
      },
      journeys: {
        where: {
          decisionPoint: { orderIndex: 1 },
        },
        include: {
          decisionPoint: { select: { orderIndex: true, name: true } },
        },
        orderBy: { enteredAt: 'desc' },
        take: 5,
      },
    },
    orderBy: { createdAt: 'desc' },
  });

  if (participants.length === 0) {
    return { notifications: [] };
  }

  const eventIds = [...new Set(participants.map((p) => p.eventId))];
  const judgeAssignments = await prisma.userEvent.findMany({
    where: { eventId: { in: eventIds }, role: 'JURI' },
    select: { eventId: true, userId: true, judgeSpecialties: true, judgeRole: true },
  });
  const judgeMetaMap = new Map(
    judgeAssignments.map((ja) => [`${ja.eventId}:${ja.userId}`, ja])
  );

  const items = [];
  const seenPublishedEvents = new Set();

  for (const p of participants) {
    const eventName = p.event?.name || 'Event Lomba';

    // 1. Evaluasi & VN Juri yang sudah SENT
    for (const fb of p.feedbacks || []) {
      const meta = judgeMetaMap.get(`${p.eventId}:${fb.judgeId}`);
      const judgeName = fb.judge?.fullName || fb.judge?.email || 'Dewan Juri';
      const judgeHeader = formatJudgeSpecialtyHeader(
        meta?.judgeSpecialties,
        judgeName,
        meta?.judgeRole || ''
      );
      const retention = getVoiceNoteRetentionMeta(fb);
      items.push({
        id: `feedback:${fb.id}`,
        type: 'FEEDBACK',
        title: `Evaluasi Masuk — ${judgeHeader}`,
        message: retention.isAudioAvailable
          ? `Voice note & ringkasan AI untuk ${p.teamName} (${eventName}) sudah dapat didengarkan & diunduh (berlaku ${retention.remainingDays} hari lagi).`
          : `Catatan pembinaan untuk ${p.teamName} (${eventName}) sudah dapat dilihat.`,
        participantId: p.id,
        eventId: p.eventId,
        teamName: p.teamName,
        eventName,
        targetTab: 'results',
        createdAt: fb.sentAt || fb.createdAt,
      });
    }

    // 2. Hasil Resmi Dipublikasikan
    const isPublished = Boolean(
      p.event?.resultsPublished || p.event?.status === 'PUBLISHED' || p.event?.status === 'ARCHIVED'
    );
    if (isPublished && !seenPublishedEvents.has(p.eventId)) {
      seenPublishedEvents.add(p.eventId);
      items.push({
        id: `published:${p.eventId}`,
        type: 'RESULTS_PUBLISHED',
        title: `Hasil Resmi Dipublikasikan — ${eventName}`,
        message: `Skor akhir, rincian aba-aba, dan klasemen resmi untuk ${p.teamName} telah dibuka oleh Admin Panitia.`,
        participantId: p.id,
        eventId: p.eventId,
        teamName: p.teamName,
        eventName,
        targetTab: 'results',
        createdAt: p.event?.updatedAt || new Date(),
      });
    }

    // 3. Panggilan DP 1
    for (const j of p.journeys || []) {
      items.push({
        id: `dp1:${j.id}`,
        type: 'DP1_CALL',
        title: `Panggilan Masuk Pos DP 1 — ${p.teamName}`,
        message: `Panitia memanggil pasukan Anda ke Pos DP 1 (${eventName}).`,
        participantId: p.id,
        eventId: p.eventId,
        teamName: p.teamName,
        eventName,
        targetTab: 'dashboard',
        createdAt: j.enteredAt,
      });
    }

    // 4. Status Revisi Berkas / Tervalidasi dari Admin Panitia
    if (p.status === 'REVISION_REQUIRED') {
      items.push({
        id: `revision:${p.id}:${new Date(p.updatedAt).getTime()}`,
        type: 'REVISION_REQUIRED',
        title: `Revisi Berkas Diperlukan — ${p.teamName}`,
        message: p.revisionNotes
          ? `${p.revisionNotes} (${eventName})`
          : `Admin Panitia meminta perbaikan berkas pendaftaran pada ${eventName}. Klik untuk melihat catatan.`,
        participantId: p.id,
        eventId: p.eventId,
        teamName: p.teamName,
        eventName,
        targetTab: 'registration',
        createdAt: p.updatedAt,
      });
    } else if (p.status === 'VALIDATED' || p.status === 'SCHEDULED') {
      items.push({
        id: `validated:${p.id}`,
        type: 'VALIDATED',
        title: `Berkas Tervalidasi — ${p.teamName}`,
        message: `Kontingen Anda pada ${eventName} resmi tervalidasi dan siap masuk antrean DP 1.`,
        participantId: p.id,
        eventId: p.eventId,
        teamName: p.teamName,
        eventName,
        targetTab: 'registration',
        createdAt: p.updatedAt,
      });
    }
  }

  items.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  return {
    notifications: items.slice(0, 30),
  };
}

/**
 * Rekap Nilai, Klasemen, Rincian Per Aba-Aba & Evaluasi Juri (100% DB) untuk Admin Panitia.
 */
export async function getPanitiaResultsData(eventIdentifier) {
  await purgeExpiredVoiceNotes();

  const event = await prisma.event.findFirst({
    where: { OR: [{ id: eventIdentifier }, { slug: eventIdentifier }] },
    select: {
      id: true,
      name: true,
      slug: true,
      eventDate: true,
      location: true,
      status: true,
      resultsPublished: true,
      scoringLocked: true,
      decisionPoints: {
        orderBy: { orderIndex: 'asc' },
        select: { orderIndex: true, code: true },
      },
    },
  });

  if (!event) {
    throw new Error('Event tidak ditemukan.');
  }

  const stageDp =
    (event.decisionPoints || []).find((d) => String(d.code || '').toUpperCase() === 'STAGE_PERFORMANCE') ||
    (event.decisionPoints || [])[(event.decisionPoints || []).length - 1] ||
    null;
  const stageOrder = stageDp?.orderIndex || null;

  const [rawPenaltyConfigJson, rawPenaltyMap, criteria, judgeAssignments, participants] = await Promise.all([
    fetchRawEventPenaltyConfig(event.id),
    fetchRawParticipantPenaltyMap(event.id),
    prisma.scoringCriterion.findMany({
      where: { eventId: event.id, isActive: true },
      orderBy: [{ orderIndex: 'asc' }, { name: 'asc' }],
    }),
    prisma.userEvent.findMany({
      where: { eventId: event.id, role: 'JURI', isActive: true },
      include: {
        user: { select: { id: true, fullName: true, email: true } },
      },
      orderBy: { assignedAt: 'asc' },
    }),
    prisma.participant.findMany({
      where: { eventId: event.id },
      include: {
        members: { select: { id: true, fullName: true, roleInTeam: true } },
        journeys: {
          include: {
            decisionPoint: { select: { orderIndex: true, code: true } },
          },
          orderBy: { enteredAt: 'asc' },
        },
        scores: {
          include: {
            criterion: {
              select: { id: true, name: true, category: true, orderIndex: true, maxScore: true, weight: true },
            },
            judge: {
              select: { id: true, fullName: true, email: true },
            },
          },
        },
        feedbacks: {
          include: {
            judge: { select: { id: true, fullName: true, email: true } },
          },
          orderBy: [{ sentAt: 'desc' }, { createdAt: 'desc' }],
        },
      },
      orderBy: [{ queueNumber: 'asc' }, { createdAt: 'asc' }],
    }),
  ]);

  const eventPenaltyConfig = normalizeEventPenaltyConfig(rawPenaltyConfigJson);

  const judgeMetaMap = new Map(judgeAssignments.map((ja) => [ja.userId, ja]));

  // Kumpulkan daftar kategori penilaian unik (rinci + gabungan juara Variasi & Formasi)
  const categoriesSet = new Set();
  const awardCategoriesSet = new Set();
  for (const c of criteria) {
    if (c.category) {
      categoriesSet.add(c.category);
      awardCategoriesSet.add(mapCategoryToAwardBucket(c.category));
    }
  }
  for (const p of participants) {
    for (const s of p.scores || []) {
      if (s.criterion?.category) {
        categoriesSet.add(s.criterion.category);
        awardCategoriesSet.add(mapCategoryToAwardBucket(s.criterion.category));
      }
    }
  }
  const categories = [...categoriesSet];
  const awardCategories = [...awardCategoriesSet];

  // Hitung skor maksimum per kategori (berdasarkan kriteria aktif)
  const categoryMaxMap = {};
  for (const cat of categories) {
    const catCriteria = criteria.filter((c) => c.category === cat);
    categoryMaxMap[cat] = catCriteria.reduce(
      (sum, c) => sum + (Number(c.maxScore) || 100) * (Number(c.weight) || 1),
      0
    );
  }
  const awardCategoryMaxMap = {};
  for (const ac of awardCategories) {
    const acCriteria = criteria.filter((c) => mapCategoryToAwardBucket(c.category) === ac);
    awardCategoryMaxMap[ac] = acCriteria.reduce(
      (sum, c) => sum + (Number(c.maxScore) || 100) * (Number(c.weight) || 1),
      0
    );
  }

  const teamRows = participants.map((p) => {
    const danton = p.members?.find((m) => String(m.roleInTeam || '').toUpperCase() === 'DANTON')?.fullName || '-';
    const categoryScores = {};
    for (const cat of categories) categoryScores[cat] = 0;
    const awardCategoryScores = {};
    for (const ac of awardCategories) awardCategoryScores[ac] = 0;

    const judgeTotalsMap = new Map();
    const criterionBreakdownMap = new Map();
    let grossTotalScore = 0;

    for (const s of p.scores || []) {
      const weighted = (Number(s.scoreValue) || 0) * (Number(s.criterion?.weight) || 1);
      grossTotalScore += weighted;
      const cat = s.criterion?.category || 'LAINNYA';
      categoryScores[cat] = Number(((categoryScores[cat] || 0) + weighted).toFixed(2));
      const awardBucket = mapCategoryToAwardBucket(cat);
      awardCategoryScores[awardBucket] = Number(((awardCategoryScores[awardBucket] || 0) + weighted).toFixed(2));

      const jId = s.judgeId;
      const jMeta = judgeMetaMap.get(jId);
      const jName = s.judge?.fullName || s.judge?.email || 'Dewan Juri';
      if (!judgeTotalsMap.has(jId)) {
        judgeTotalsMap.set(jId, {
          judgeId: jId,
          judgeName: jName,
          judgeDisplayHeader: formatJudgeSpecialtyHeader(jMeta?.judgeSpecialties, jName, jMeta?.judgeRole || ''),
          total: 0,
          itemsCount: 0,
        });
      }
      const jt = judgeTotalsMap.get(jId);
      jt.total = Number((jt.total + weighted).toFixed(2));
      jt.itemsCount += 1;

      const cId = s.criterionId;
      if (!criterionBreakdownMap.has(cId)) {
        criterionBreakdownMap.set(cId, {
          criterionId: cId,
          name: s.criterion?.name || 'Kriteria',
          category: cat,
          orderIndex: s.criterion?.orderIndex ?? 999,
          maxScore: Number(s.criterion?.maxScore) || 100,
          totalScore: 0,
          judgeEntries: [],
        });
      }
      const cb = criterionBreakdownMap.get(cId);
      cb.totalScore = Number((cb.totalScore + weighted).toFixed(2));
      cb.judgeEntries.push({
        judgeId: jId,
        judgeName: jName,
        judgeDisplayHeader: formatJudgeSpecialtyHeader(jMeta?.judgeSpecialties, jName, jMeta?.judgeRole || ''),
        scoreValue: Number(s.scoreValue) || 0,
      });
    }

    const feedbacks = (p.feedbacks || []).map((fb) => {
      const jMeta = judgeMetaMap.get(fb.judgeId);
      const jName = fb.judge?.fullName || fb.judge?.email || 'Dewan Juri';
      const retention = getVoiceNoteRetentionMeta(fb);
      const activeAudioUrl = retention.isAudioAvailable ? fb.audioStorageUrl : null;
      return {
        id: fb.id,
        judgeId: fb.judgeId,
        judgeName: jName,
        judgeDisplayHeader: formatJudgeSpecialtyHeader(jMeta?.judgeSpecialties, jName, jMeta?.judgeRole || ''),
        status: fb.status,
        audioStorageUrl: activeAudioUrl,
        audioDownloadUrl: activeAudioUrl
          ? buildVoiceNoteDownloadUrl(activeAudioUrl, `VoiceNote_${p.teamName || 'Tim'}_${jName}`)
          : null,
        audioExpiresAt: retention.audioExpiresAt,
        audioDeletedAt: retention.audioDeletedAt,
        audioExpired: retention.isAudioExpired,
        audioRemainingDays: retention.remainingDays,
        audioRemainingHours: retention.remainingHours,
        refinedText: fb.refinedText || fb.rawTranscript || '',
        sentAt: fb.sentAt || fb.createdAt,
      };
    });

    const criterionBreakdown = [...criterionBreakdownMap.values()].sort(
      (a, b) => a.orderIndex - b.orderIndex
    );

    const judgesScored = [...judgeTotalsMap.values()];
    const hasScores = judgesScored.length > 0;
    const performanceTimer = buildDp4PerformanceTimer(p.journeys || [], stageOrder);
    const rawPenalty = rawPenaltyMap.get(p.id)?.penaltyJson ?? null;
    const penaltySummary = computeParticipantPenaltySummary({
      durationSeconds: performanceTimer?.durationSeconds ?? null,
      eventPenaltyConfig,
      participantPenaltyRaw: rawPenalty,
    });
    const roundedGross = Number(grossTotalScore.toFixed(2));
    const netTotalScore = hasScores
      ? Number((roundedGross - penaltySummary.totalPenalty).toFixed(2))
      : 0;

    return {
      participantId: p.id,
      teamName: p.teamName,
      schoolName: p.schoolName,
      category: p.category,
      danton,
      queueNumber: p.queueNumber,
      registrationNumber: p.registrationNumber || `REG-${p.id.slice(0, 6).toUpperCase()}`,
      status: p.status,
      hasScores,
      judgesScoredCount: judgesScored.length,
      grossTotalScore: roundedGross,
      penaltyPoints: penaltySummary.totalPenalty,
      penaltySummary,
      performanceTimer,
      totalScore: netTotalScore,
      categoryScores,
      awardCategoryScores,
      judgesBreakdown: judgesScored,
      criterionBreakdown,
      feedbacks,
    };
  });

  // Urutkan tim: tim yang sudah dinilai di atas (skor akhir net tertinggi ke terendah), lalu tim belum dinilai
  const sortedTeams = [...teamRows].sort((a, b) => {
    if (a.hasScores !== b.hasScores) return a.hasScores ? -1 : 1;
    if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
    return (a.queueNumber ?? 999) - (b.queueNumber ?? 999);
  });

  let rankCounter = 0;
  const rankedParticipants = sortedTeams.map((row) => {
    if (row.hasScores) {
      rankCounter += 1;
      return {
        ...row,
        rank: rankCounter,
        predicateTitle: getLkbbPredicateTitle(rankCounter),
      };
    }
    return {
      ...row,
      rank: null,
      predicateTitle: 'BELUM DINILAI',
    };
  });

  const scoredCount = rankedParticipants.filter((r) => r.hasScores).length;
  const totalFeedbackSent = rankedParticipants.reduce(
    (sum, r) => sum + r.feedbacks.filter((f) => f.status === 'SENT').length,
    0
  );

  return {
    event: {
      ...event,
      isPublished: Boolean(event.resultsPublished || event.status === 'PUBLISHED'),
      penaltyConfig: eventPenaltyConfig,
    },
    penaltyConfig: eventPenaltyConfig,
    summary: {
      totalParticipants: rankedParticipants.length,
      scoredParticipants: scoredCount,
      totalJudges: judgeAssignments.length,
      totalCriteria: criteria.length,
      totalFeedbackSent,
      topTeam: rankedParticipants.find((r) => r.rank === 1) || null,
    },
    categories: categories.map((cat) => ({
      key: cat,
      label: BEST_CATEGORY_LABELS[cat.toUpperCase()] || `Best ${cat}`,
      maxScorePerJudge: categoryMaxMap[cat] || 0,
    })),
    awardCategories: awardCategories.map((ac) => ({
      key: ac,
      label: BEST_CATEGORY_LABELS[ac.toUpperCase()] || `Best ${ac}`,
      maxScorePerJudge: awardCategoryMaxMap[ac] || 0,
    })),
    participants: rankedParticipants,
  };
}

export async function getEventPenaltyConfig(eventIdentifier) {
  const event = await prisma.event.findFirst({
    where: { OR: [{ id: eventIdentifier }, { slug: eventIdentifier }] },
    select: { id: true, name: true },
  });
  if (!event) throw new Error('Event tidak ditemukan.');

  const rawJson = await fetchRawEventPenaltyConfig(event.id);
  return {
    eventId: event.id,
    eventName: event.name,
    penaltyConfig: normalizeEventPenaltyConfig(rawJson),
  };
}

export async function updateEventPenaltyConfig(eventIdentifier, configPayload, actorUserId = null) {
  const event = await prisma.event.findFirst({
    where: { OR: [{ id: eventIdentifier }, { slug: eventIdentifier }] },
    select: { id: true, name: true },
  });
  if (!event) throw new Error('Event tidak ditemukan.');

  const normalizedConfig = normalizeEventPenaltyConfig(configPayload);
  const serializedConfig = JSON.stringify(normalizedConfig);

  await prisma.$executeRaw`UPDATE "Event" SET "penaltyConfigJson" = ${serializedConfig} WHERE id = ${event.id}`;

  await prisma.auditLog.create({
    data: {
      eventId: event.id,
      userId: actorUserId,
      action: 'UPDATE_EVENT_PENALTY_CONFIG',
      resource: `Event:${event.id}`,
      payload: JSON.stringify(normalizedConfig),
    },
  });

  return normalizedConfig;
}

export async function updateParticipantPenalty(
  eventIdentifier,
  participantId,
  penaltyPayload,
  actorUserId = null
) {
  const participant = await prisma.participant.findUnique({
    where: { id: participantId },
    include: {
      event: {
        select: {
          id: true,
          slug: true,
          decisionPoints: {
            orderBy: { orderIndex: 'asc' },
            select: { orderIndex: true, code: true },
          },
        },
      },
      journeys: {
        include: {
          decisionPoint: { select: { orderIndex: true, code: true } },
        },
        orderBy: { enteredAt: 'asc' },
      },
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
    throw new Error('Kontingen tidak terdaftar pada event ini.');
  }

  const rawPenaltyConfigJson = await fetchRawEventPenaltyConfig(participant.eventId);
  const eventPenaltyConfig = normalizeEventPenaltyConfig(rawPenaltyConfigJson);
  const stageDp =
    (participant.event?.decisionPoints || []).find(
      (d) => String(d.code || '').toUpperCase() === 'STAGE_PERFORMANCE'
    ) ||
    (participant.event?.decisionPoints || [])[(participant.event?.decisionPoints || []).length - 1] ||
    null;
  const timer = buildDp4PerformanceTimer(participant.journeys || [], stageDp?.orderIndex || null);
  const normalizedPayload = normalizeParticipantPenaltyPayload(penaltyPayload);

  const summary = computeParticipantPenaltySummary({
    durationSeconds: timer?.durationSeconds ?? null,
    eventPenaltyConfig,
    participantPenaltyRaw: normalizedPayload,
  });

  const serializedPenalty = JSON.stringify(normalizedPayload);
  await prisma.$executeRaw`UPDATE "Participant" SET "penaltyJson" = ${serializedPenalty}, "penaltyPoints" = ${summary.totalPenalty} WHERE id = ${participant.id}`;

  await prisma.auditLog.create({
    data: {
      eventId: participant.eventId,
      userId: actorUserId,
      action: 'UPDATE_PARTICIPANT_PENALTY',
      resource: `Participant:${participant.id}`,
      payload: JSON.stringify({
        participantId: participant.id,
        teamName: participant.teamName,
        totalPenalty: summary.totalPenalty,
        timePenaltyPoints: summary.timePenalty.points,
        otherPenaltyPoints: summary.otherPenaltyPoints,
      }),
    },
  });

  return summary;
}

/**
 * Mengubah status publikasi hasil akhir oleh Admin Panitia (Event.resultsPublished)
 * + otomatis mengirim notifikasi Web Push ke peserta saat dipublikasikan.
 */
export async function publishPanitiaEventResults(
  eventIdentifier,
  resultsPublished,
  actorUserId = null
) {
  const event = await prisma.event.findFirst({
    where: { OR: [{ id: eventIdentifier }, { slug: eventIdentifier }] },
    select: { id: true, name: true, status: true, resultsPublished: true },
  });

  if (!event) {
    throw new Error('Event tidak ditemukan.');
  }

  const nextPublished = Boolean(resultsPublished);
  const nextStatus = nextPublished
    ? 'PUBLISHED'
    : event.status === 'PUBLISHED'
    ? 'SCORING_REVIEW'
    : event.status;

  // Hitung & simpan totalScore terbaru ke tabel Participant saat mempublikasikan
  if (nextPublished) {
    const data = await getPanitiaResultsData(event.id);
    for (const p of data.participants) {
      if (p.hasScores) {
        await prisma.participant.update({
          where: { id: p.participantId },
          data: {
            totalScore: p.totalScore,
            status: 'FINALIZED',
          },
        });
      }
    }
  }

  const updated = await prisma.event.update({
    where: { id: event.id },
    data: {
      resultsPublished: nextPublished,
      status: nextStatus,
    },
    select: {
      id: true,
      name: true,
      slug: true,
      status: true,
      resultsPublished: true,
    },
  });

  await prisma.auditLog.create({
    data: {
      eventId: event.id,
      userId: actorUserId,
      action: nextPublished ? 'PUBLISH_EVENT_RESULTS' : 'UNPUBLISH_EVENT_RESULTS',
      resource: `Event:${event.id}`,
      payload: JSON.stringify({
        resultsPublished: nextPublished,
        status: nextStatus,
      }),
    },
  });

  if (nextPublished) {
    void notifyEventResultsPublished({
      eventId: event.id,
      eventName: event.name,
    });
  }

  return updated;
}

