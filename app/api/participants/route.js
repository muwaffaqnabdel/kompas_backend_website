import { NextResponse } from 'next/server';
import { getPanitiaOverviewData } from '@/lib/data-service';
import { requireAdminPanitia } from '@/lib/auth';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const eventId = searchParams.get('eventId') || null;
    const status = searchParams.get('status');

    const authCheck = await requireAdminPanitia(request, eventId);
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

    const data = await getPanitiaOverviewData(targetEventId);
    let participants = data.participants || [];

    if (status) {
      participants = participants.filter((p) => p.status === status);
    }

    return NextResponse.json({
      success: true,
      participants,
      total: participants.length,
    });
  } catch (error) {
    console.error('[API GET PARTICIPANTS ERROR]', error);
    return NextResponse.json(
      { success: false, message: 'Gagal mengambil data peserta.', error: error.message },
      { status: 500 }
    );
  }
}
