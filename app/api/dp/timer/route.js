import { NextResponse } from 'next/server';
import { controlDp4Timer } from '@/lib/data-service';
import { requirePanitiaDP } from '@/lib/auth';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function POST(request) {
  try {
    const body = await request.json();
    const { eventId, participantId, action = 'START', operatorName, clientTimestamp } = body;

    const authCheck = await requirePanitiaDP(request, eventId || null);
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

    const result = await controlDp4Timer({
      eventId: targetEventId,
      participantId: participantId || null,
      action,
      clientTimestamp: clientTimestamp || null,
      operatorName: operatorName || authCheck.user?.fullName || 'Petugas DP 04',
    });

    if (!result.success) {
      return NextResponse.json(result, { status: 400 });
    }

    return NextResponse.json(result);
  } catch (error) {
    console.error('[API DP4 TIMER ERROR]', error);
    return NextResponse.json(
      {
        success: false,
        message: 'Gagal mengontrol timer penampilan DP 04.',
        error: error.message,
      },
      { status: 500 }
    );
  }
}

