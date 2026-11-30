import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { verifyParticipantDocs } from '@/lib/data-service';
import { requireAdminPanitia } from '@/lib/auth';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function PATCH(request, { params }) {
  try {
    const { id } = await params;

    // Resolve participant's eventId agar RBAC tervalidasi ketat pada event pemilik peserta
    const targetParticipant = await prisma.participant.findUnique({
      where: { id },
      select: { id: true, eventId: true },
    });

    const authCheck = await requireAdminPanitia(request, targetParticipant?.eventId || null);
    if (!authCheck.authorized) {
      return authCheck.response;
    }

    if (!targetParticipant) {
      return NextResponse.json(
        { success: false, message: 'Data kontingen tidak ditemukan.' },
        { status: 404 }
      );
    }

    const body = await request.json();
    const { status, revisionNote, adminName } = body;

    if (!['VALIDATED', 'REVISION_REQUIRED', 'SUBMITTED'].includes(status)) {
      return NextResponse.json(
        { success: false, message: 'Status verifikasi tidak valid. Gunakan VALIDATED, REVISION_REQUIRED, atau SUBMITTED.' },
        { status: 400 }
      );
    }

    const updatedParticipant = await verifyParticipantDocs(id, {
      status,
      revisionNote,
      adminName: adminName || authCheck.user?.fullName || 'Admin Panitia',
    });

    return NextResponse.json({
      success: true,
      message: `Status berkas berhasil diubah menjadi ${status}.`,
      participant: updatedParticipant,
    });
  } catch (error) {
    console.error('[API VERIFY PARTICIPANT ERROR]', error);
    return NextResponse.json(
      { success: false, message: 'Gagal memverifikasi berkas peserta.', error: error.message },
      { status: 500 }
    );
  }
}
