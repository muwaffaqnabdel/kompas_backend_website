import { NextResponse } from 'next/server';
import { getDocCheckParticipants } from '@/lib/data-service';
import { requirePanitiaDP } from '@/lib/auth';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const eventId = searchParams.get('eventId') || null;

    const authCheck = await requirePanitiaDP(request, eventId);
    if (!authCheck.authorized) {
      return authCheck.response;
    }

    const targetEventId = authCheck.targetEventId || eventId;
    if (!targetEventId) {
      return NextResponse.json(
        { success: false, message: 'eventId wajib disertakan.' },
        { status: 400 }
      );
    }

    const participants = await getDocCheckParticipants(targetEventId);

    return NextResponse.json({
      success: true,
      eventId: targetEventId,
      total: participants.length,
      participants,
    });
  } catch (error) {
    console.error('[API GET DOC CHECK PARTICIPANTS ERROR]', error);
    return NextResponse.json(
      { success: false, message: 'Gagal mengambil data berkas peserta untuk Pos DP Dokumen.', error: error.message },
      { status: 500 }
    );
  }
}
