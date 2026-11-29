import { NextResponse } from 'next/server';
import { getDPTransitionLogs } from '@/lib/data-service';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const eventId = searchParams.get('eventId') || 'evt-lkbb-2026';

    const logs = await getDPTransitionLogs(eventId);
    return NextResponse.json({
      success: true,
      eventId,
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

