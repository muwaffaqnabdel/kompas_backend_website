import { NextResponse } from 'next/server';
import { requireAdminPanitia } from '@/lib/auth';
import { getPanitiaResultsData } from '@/lib/peserta-service';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const eventId = searchParams.get('eventId') || searchParams.get('slug') || null;

    const authCheck = await requireAdminPanitia(request, eventId);
    if (!authCheck.authorized) return authCheck.response;

    const targetEventId = authCheck.targetEventId || eventId;
    if (!targetEventId) {
      return NextResponse.json(
        { success: false, message: 'Target Event ID wajib disertakan.' },
        { status: 400 }
      );
    }

    const data = await getPanitiaResultsData(targetEventId);
    return NextResponse.json({
      success: true,
      ...data,
    });
  } catch (error) {
    console.error('[API GET PANITIA RESULTS ERROR]', error);
    return NextResponse.json(
      { success: false, message: error.message || 'Gagal memuat rekap nilai dan klasemen.', error: error.message },
      { status: 500 }
    );
  }
}

