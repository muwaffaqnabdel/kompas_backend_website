import { NextResponse } from 'next/server';
import { resetDPMovement } from '@/lib/data-service';
import { requirePanitiaDP } from '@/lib/auth';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const eventId = body?.eventId || null;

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

    const result = await resetDPMovement(targetEventId);

    return NextResponse.json({
      success: true,
      ...result,
    });
  } catch (error) {
    console.error('[API RESET DP ERROR]', error);
    return NextResponse.json(
      { success: false, message: 'Gagal mereset posisi pos DP.', error: error.message },
      { status: 500 }
    );
  }
}
