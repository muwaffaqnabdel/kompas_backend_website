import { NextResponse } from 'next/server';
import { requireAdminPanitia } from '@/lib/auth';
import {
  getEventPenaltyConfig,
  updateEventPenaltyConfig,
  updateParticipantPenalty,
  getPanitiaResultsData,
} from '@/lib/peserta-service';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const eventId = searchParams.get('eventId') || searchParams.get('slug') || null;
    if (!eventId) {
      return NextResponse.json(
        { success: false, message: 'eventId wajib disertakan.' },
        { status: 400 }
      );
    }

    const auth = await requireAdminPanitia(request, eventId);
    if (!auth.authorized) return auth.response;

    const data = await getEventPenaltyConfig(auth.targetEventId || eventId);
    return NextResponse.json({ success: true, ...data });
  } catch (error) {
    console.error('[API GET PANITIA PENALTY CONFIG ERROR]', error);
    return NextResponse.json(
      { success: false, message: error.message || 'Gagal memuat aturan penalti event.' },
      { status: 400 }
    );
  }
}

export async function PUT(request) {
  try {
    const body = await request.json();
    const { eventId, type = 'PARTICIPANT_PENALTY', participantId, config, penalty } = body || {};

    if (!eventId) {
      return NextResponse.json(
        { success: false, message: 'eventId wajib disertakan.' },
        { status: 400 }
      );
    }

    const auth = await requireAdminPanitia(request, eventId);
    if (!auth.authorized) return auth.response;

    if (type === 'EVENT_CONFIG') {
      const savedConfig = await updateEventPenaltyConfig(eventId, config, auth.user.userId);
      const refreshed = await getPanitiaResultsData(eventId);
      return NextResponse.json({
        success: true,
        message: 'Pengaturan penalti event berhasil disimpan.',
        penaltyConfig: savedConfig,
        results: refreshed,
      });
    }

    if (!participantId) {
      return NextResponse.json(
        { success: false, message: 'participantId wajib disertakan.' },
        { status: 400 }
      );
    }

    const updated = await updateParticipantPenalty(
      eventId,
      participantId,
      penalty,
      auth.user.userId
    );
    const refreshed = await getPanitiaResultsData(eventId);

    return NextResponse.json({
      success: true,
      message: `Penalti kontingen berhasil disimpan (Total pengurangan: -${updated.totalPenalty} poin).`,
      penaltySummary: updated,
      results: refreshed,
    });
  } catch (error) {
    console.error('[API PUT PANITIA PENALTY ERROR]', error);
    return NextResponse.json(
      { success: false, message: error.message || 'Gagal menyimpan penalti.' },
      { status: 400 }
    );
  }
}
