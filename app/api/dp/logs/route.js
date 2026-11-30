import { NextResponse } from 'next/server';
import { getDPTransitionLogs } from '@/lib/data-service';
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

    const logs = await getDPTransitionLogs(targetEventId);
    return NextResponse.json({
      success: true,
      eventId: targetEventId,
      total: logs.length,
      logs,
    });
  } catch (error) {
    console.error('[API GET DP LOGS ERROR]', error);
    return NextResponse.json(
      { success: false, message: 'Gagal memuat riwayat transisi pos DP.', error: error.message },
      { status: 500 }
    );
  }
}
