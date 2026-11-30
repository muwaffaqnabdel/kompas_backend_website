import { NextResponse } from 'next/server';
import { getPanitiaOverviewData } from '@/lib/data-service';
import { requireAdminPanitia } from '@/lib/auth';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const eventId = searchParams.get('eventId') || null;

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
    return NextResponse.json({
      success: true,
      ...data,
    });
  } catch (error) {
    console.error('[API PANITIA OVERVIEW ERROR]', error);
    return NextResponse.json(
      { success: false, message: 'Gagal mengambil data operasional panitia.', error: error.message },
      { status: 500 }
    );
  }
}
