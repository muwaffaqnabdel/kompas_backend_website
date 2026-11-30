import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { prisma } from './prisma.js';

const JWT_SECRET = process.env.JWT_SECRET || 'kompas_paskibra_super_secure_jwt_secret_key_2026';

const DEFAULT_EVENT_ALIASES = [
  'evt-lkbb-2026',
  '08007fe4-8f16-4324-b815-2cb8ead844af',
  'lkbb-nasional-2026',
];

export async function hashPassword(plainPassword) {
  return await bcrypt.hash(plainPassword, 10);
}

export async function comparePassword(plainPassword, hashedPassword) {
  return await bcrypt.compare(plainPassword, hashedPassword);
}

export function signJwtToken(payload, expiresIn = '7d') {
  return jwt.sign(payload, JWT_SECRET, { expiresIn });
}

export function verifyJwtToken(token) {
  try {
    return jwt.verify(token, JWT_SECRET);
  } catch {
    return null;
  }
}

function jsonError(code, message, status) {
  return new Response(
    JSON.stringify({
      success: false,
      code,
      message,
    }),
    { status, headers: { 'Content-Type': 'application/json' } }
  );
}

function extractRequestToken(request) {
  const cookieToken = request.cookies?.get('kompas_session')?.value;
  const authHeader = request.headers?.get('authorization');
  const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
  return cookieToken || bearerToken || null;
}

function requireValidJwt(request, unauthMessage) {
  const token = extractRequestToken(request);
  if (!token) {
    return {
      ok: false,
      response: jsonError('UNAUTHORIZED', unauthMessage, 401),
    };
  }

  const decoded = verifyJwtToken(token);
  if (!decoded || !decoded.userId) {
    return {
      ok: false,
      response: jsonError(
        'TOKEN_INVALID',
        'Sesi kedaluwarsa atau token tidak valid. Silakan login kembali.',
        401
      ),
    };
  }

  return { ok: true, decoded };
}

/**
 * Cocokkan `explicitEventId` (boleh berupa UUID maupun slug) terhadap daftar penugasan event user.
 * Jika `explicitEventId` adalah slug yang belum ada di JWT lama, lakukan resolusi ringan ke DB.
 */
async function resolveMatchingEventAssignment(roleAssignments = [], explicitEventId = null) {
  if (!explicitEventId) return roleAssignments[0] || null;

  const target = String(explicitEventId).trim();
  const isDefaultAlias = DEFAULT_EVENT_ALIASES.includes(target);

  const directMatch = roleAssignments.find(
    (r) =>
      r.eventId === target ||
      (r.eventSlug && r.eventSlug === target) ||
      (isDefaultAlias && DEFAULT_EVENT_ALIASES.includes(r.eventId))
  );
  if (directMatch) return directMatch;

  // Fallback: jika target adalah slug event (misal "forda"), cocokkan UUID-nya via DB
  try {
    const ev = await prisma.event.findFirst({
      where: { OR: [{ id: target }, { slug: target }] },
      select: { id: true, slug: true },
    });
    if (ev) {
      const resolvedMatch = roleAssignments.find(
        (r) => r.eventId === ev.id || (r.eventSlug && r.eventSlug === ev.slug)
      );
      if (resolvedMatch) return resolvedMatch;
    }
  } catch {
    // Abaikan error DB fallback; biarkan gagal tertutup (fail-closed)
  }

  return null;
}

/**
 * Middleware Guard Khusus Super Admin
 * Memastikan request memiliki token valid dan user berstatus globalRole: SUPER_ADMIN.
 */
export async function requireSuperAdmin(request) {
  const auth = requireValidJwt(
    request,
    'Autentikasi diperlukan. Silakan login sebagai Super Admin terlebih dahulu.'
  );
  if (!auth.ok) return { authorized: false, response: auth.response };

  if (auth.decoded.globalRole !== 'SUPER_ADMIN') {
    return {
      authorized: false,
      response: jsonError(
        'FORBIDDEN',
        'Akses ditolak. Tindakan ini memerlukan hak akses SUPER_ADMIN.',
        403
      ),
    };
  }

  return {
    authorized: true,
    user: auth.decoded,
  };
}

/**
 * Middleware Guard Khusus Admin Panitia (Strict RBAC — tanpa bypass dev/demo)
 * Memastikan user memiliki hak akses ADMIN_PANITIA pada event tertentu atau SUPER_ADMIN.
 */
export async function requireAdminPanitia(request, explicitEventId = null) {
  const auth = requireValidJwt(
    request,
    'Autentikasi diperlukan. Silakan login sebagai Admin Panitia terlebih dahulu.'
  );
  if (!auth.ok) return { authorized: false, response: auth.response };

  const decoded = auth.decoded;

  // Super Admin memiliki hak akses penuh (supervisi seluruh event lomba)
  if (decoded.globalRole === 'SUPER_ADMIN') {
    return {
      authorized: true,
      user: decoded,
      isSuperAdmin: true,
      targetEventId: explicitEventId,
    };
  }

  const adminEvents = (decoded.assignedRoles || []).filter((r) => r.role === 'ADMIN_PANITIA');

  if (adminEvents.length === 0) {
    return {
      authorized: false,
      response: jsonError(
        'FORBIDDEN',
        'Akses ditolak. Akun Anda tidak memiliki penugasan sebagai Admin Panitia.',
        403
      ),
    };
  }

  if (explicitEventId) {
    const matched = await resolveMatchingEventAssignment(adminEvents, explicitEventId);
    if (!matched) {
      return {
        authorized: false,
        response: jsonError(
          'FORBIDDEN_EVENT',
          'Akses ditolak. Anda tidak memiliki hak akses Admin Panitia untuk event ini.',
          403
        ),
      };
    }

    return {
      authorized: true,
      user: decoded,
      isSuperAdmin: false,
      targetEventId: matched.eventId,
    };
  }

  return {
    authorized: true,
    user: decoded,
    isSuperAdmin: false,
    targetEventId: adminEvents[0].eventId,
  };
}

/**
 * Middleware Guard Khusus Panitia DP (dan Admin Panitia event terkait / Super Admin)
 * Melindungi seluruh operasi Pos Daerah Persiapan (/api/dp/*) secara ketat per event.
 */
export async function requirePanitiaDP(request, explicitEventId = null) {
  const auth = requireValidJwt(
    request,
    'Autentikasi diperlukan. Silakan login sebagai Petugas Pos DP atau Admin Panitia terlebih dahulu.'
  );
  if (!auth.ok) return { authorized: false, response: auth.response };

  const decoded = auth.decoded;

  // Super Admin memiliki hak supervisi penuh
  if (decoded.globalRole === 'SUPER_ADMIN') {
    return {
      authorized: true,
      user: decoded,
      role: 'SUPER_ADMIN',
      isSuperAdmin: true,
      targetEventId: explicitEventId,
    };
  }

  const dpOrAdminEvents = (decoded.assignedRoles || []).filter(
    (r) => r.role === 'PANITIA_DP' || r.role === 'ADMIN_PANITIA'
  );

  if (dpOrAdminEvents.length === 0) {
    return {
      authorized: false,
      response: jsonError(
        'FORBIDDEN',
        'Akses ditolak. Endpoint ini khusus untuk Petugas Pos DP atau Admin Panitia.',
        403
      ),
    };
  }

  if (explicitEventId) {
    const matched = await resolveMatchingEventAssignment(dpOrAdminEvents, explicitEventId);
    if (!matched) {
      return {
        authorized: false,
        response: jsonError(
          'FORBIDDEN_EVENT',
          'Akses ditolak. Anda tidak memiliki penugasan Pos DP atau Admin Panitia pada event ini.',
          403
        ),
      };
    }

    return {
      authorized: true,
      user: decoded,
      role: matched.role,
      isSuperAdmin: false,
      assignedDpId: matched.assignedDpId || null,
      targetEventId: matched.eventId,
    };
  }

  const primary = dpOrAdminEvents[0];
  return {
    authorized: true,
    user: decoded,
    role: primary.role,
    isSuperAdmin: false,
    assignedDpId: primary.assignedDpId || null,
    targetEventId: primary.eventId,
  };
}

/**
 * Middleware Guard Khusus Dewan Juri
 * Memastikan request memiliki token valid dan user memiliki penugasan role `JURI` pada event yang diminta (atau SUPER_ADMIN).
 */
export async function requireJuri(request, explicitEventId = null) {
  const auth = requireValidJwt(
    request,
    'Autentikasi Dewan Juri diperlukan. Silakan login atau masukkan PIN Juri terlebih dahulu.'
  );
  if (!auth.ok) return { authorized: false, response: auth.response };

  const decoded = auth.decoded;

  // Super Admin memiliki hak supervisi penuh
  if (decoded.globalRole === 'SUPER_ADMIN') {
    return {
      authorized: true,
      user: decoded,
      isSuperAdmin: true,
      targetEventId: explicitEventId,
      juriEvents: decoded.assignedRoles || [],
    };
  }

  const juriEvents = (decoded.assignedRoles || []).filter((r) => r.role === 'JURI');

  if (juriEvents.length === 0) {
    return {
      authorized: false,
      response: jsonError(
        'FORBIDDEN',
        'Akses ditolak. Akun Anda belum memiliki penugasan aktif sebagai Dewan Juri.',
        403
      ),
    };
  }

  if (explicitEventId) {
    const matchedAssignment = await resolveMatchingEventAssignment(juriEvents, explicitEventId);

    if (!matchedAssignment) {
      return {
        authorized: false,
        response: jsonError(
          'FORBIDDEN_EVENT',
          'Akses ditolak. Anda tidak memiliki penugasan sebagai Dewan Juri pada event ini.',
          403
        ),
      };
    }

    return {
      authorized: true,
      user: decoded,
      isSuperAdmin: false,
      targetEventId: matchedAssignment.eventId,
      juriEvents,
    };
  }

  return {
    authorized: true,
    user: decoded,
    isSuperAdmin: false,
    targetEventId: juriEvents[0].eventId,
    juriEvents,
  };
}

/**
 * Middleware Guard Khusus Role Peserta
 * Mengizinkan akun Peserta (user dengan role PESERTA atau user pendaftar baru yang belum punya role staff) serta SUPER_ADMIN.
 * Menolak akun khusus staff (ADMIN_PANITIA / PANITIA_DP / JURI) yang tidak merangkap PESERTA.
 */
export async function requirePeserta(request) {
  const auth = requireValidJwt(
    request,
    'Silakan masuk (login) terlebih dahulu untuk mengelola Profil Kontingen dan pendaftaran lomba.'
  );
  if (!auth.ok) return { authorized: false, response: auth.response };

  const decoded = auth.decoded;

  if (decoded.globalRole === 'SUPER_ADMIN') {
    return {
      authorized: true,
      user: decoded,
      isSuperAdmin: true,
    };
  }

  const roles = Array.isArray(decoded.assignedRoles) ? decoded.assignedRoles : [];
  const hasPesertaRole = roles.some((r) => r.role === 'PESERTA');
  const hasOnlyStaffRoles = roles.length > 0 && !hasPesertaRole;

  if (hasOnlyStaffRoles) {
    return {
      authorized: false,
      response: jsonError(
        'FORBIDDEN',
        'Akses ditolak. Endpoint ini khusus untuk akun Kontingen / Peserta.',
        403
      ),
    };
  }

  return {
    authorized: true,
    user: decoded,
    isSuperAdmin: false,
  };
}

/**
 * Resolusi alur navigasi berdasarkan PRD (PRDWEBSITEPASKIBRA_FLOW_PER_ROLE.md):
 */
export function resolveUserNavigation(user, activeUserEvents = []) {
  if (user.globalRole === 'SUPER_ADMIN') {
    return {
      redirectPath: '/admin/overview',
      role: 'SUPER_ADMIN',
      scope: 'GLOBAL',
      eventsCount: activeUserEvents.length,
    };
  }

  if (!activeUserEvents || activeUserEvents.length === 0) {
    return {
      redirectPath: '/waiting-assignment',
      role: 'USER',
      scope: 'UNASSIGNED',
      eventsCount: 0,
    };
  }

  if (activeUserEvents.length === 1) {
    const ue = activeUserEvents[0];
    const eventId = ue.eventId;

    switch (ue.role) {
      case 'ADMIN_PANITIA':
        return {
          redirectPath: `/panitia/dashboard?eventId=${eventId}`,
          role: 'ADMIN_PANITIA',
          eventId,
          event: ue.event,
        };
      case 'PANITIA_DP':
        return {
          redirectPath: `/dp/workstation?eventId=${eventId}${ue.assignedDpId ? `&dpId=${ue.assignedDpId}` : ''}`,
          role: 'PANITIA_DP',
          eventId,
          assignedDpId: ue.assignedDpId,
          event: ue.event,
        };
      case 'JURI':
        return {
          redirectPath: `/juri/dashboard?eventId=${eventId}`,
          role: 'JURI',
          eventId,
          event: ue.event,
        };
      case 'PESERTA':
      default:
        return {
          redirectPath: `/peserta/dashboard?eventId=${eventId}`,
          role: 'PESERTA',
          eventId,
          event: ue.event,
        };
    }
  }

  return {
    redirectPath: '/select-event',
    role: 'MULTI_ROLE',
    scope: 'MULTI_EVENT',
    eventsCount: activeUserEvents.length,
    events: activeUserEvents.map((ue) => ({
      eventId: ue.eventId,
      eventName: ue.event?.name,
      role: ue.role,
      assignedDpId: ue.assignedDpId,
    })),
  };
}
