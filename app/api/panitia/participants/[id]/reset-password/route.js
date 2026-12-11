import { NextResponse } from 'next/server';
import { requireAdminPanitia } from '@/lib/auth';
import { resetParticipantPasswordByPanitia } from '@/lib/password-reset-service';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function POST(request, context) {
  try {
    const params = await context.params;
    const participantId = params?.id;
    const body = await request.json().catch(() => ({}));

    const authCheck = await requireAdminPanitia(request, body.eventId || null);
    if (!authCheck.authorized) return authCheck.response;

    const result = await resetParticipantPasswordByPanitia({
      eventIdentifier: authCheck.targetEventId || body.eventId || null,
      participantId,
      newPassword: body.newPassword,
      actorUserId: authCheck.user?.userId || null,
    });

    return NextResponse.json({
      success: true,
      message: `Password akun ${result.teamName} berhasil direset.`,
      result,
    });
  } catch (error) {
    console.error('[API POST PANITIA RESET PASSWORD ERROR]', error);
    return NextResponse.json(
      { success: false, message: error.message || 'Gagal mereset password akun peserta.' },
      { status: 400 }
    );
  }
}

