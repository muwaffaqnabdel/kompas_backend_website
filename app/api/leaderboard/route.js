import { NextResponse } from 'next/server';
import { getLeaderboardData } from '@/lib/data-service';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const eventId = searchParams.get('eventId') || 'evt-lkbb-2026';

    const data = await getLeaderboardData(eventId);
    return NextResponse.json({
      success: true,
      published: Boolean(data.published),
      event: data.event || null,
      leaderboard: data.leaderboard || [],
      totalTeams: (data.leaderboard || []).length,
      message: data.message || undefined,
      updatedAt: new Date().toISOString(),
    });
  } catch (error) {
    console.error('[API GET LEADERBOARD ERROR]', error);
    return NextResponse.json(
      { success: false, message: 'Gagal mengambil data klasemen lomba.', error: error.message },
      { status: 500 }
    );
  }
}
