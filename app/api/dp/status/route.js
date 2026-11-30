import { NextResponse } from 'next/server';
import { getDPStatusData } from '@/lib/data-service';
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

    const data = await getDPStatusData(targetEventId);
    return NextResponse.json({
      success: true,
      ...data,
    });
  } catch (error) {
    console.error('[API GET DP STATUS ERROR]', error);
    return NextResponse.json(
      { success: false, message: 'Gagal mengambil status pos DP.', error: error.message },
      { status: 500 }
    );
  }
}
