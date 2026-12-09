import { NextResponse } from 'next/server';
import { executeAtomicDPMove } from '@/lib/data-service';
import { requirePanitiaDP } from '@/lib/auth';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function POST(request) {
  try {
    const body = await request.json();
    const { eventId, participantId, toDpIndex, operatorName } = body;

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

    if (!participantId || (participantId !== 'SIMULATE_NEXT' && !toDpIndex)) {
      return NextResponse.json(
        { success: false, message: 'participantId dan toDpIndex wajib diisi.' },
        { status: 400 }
      );
    }

    const result = await executeAtomicDPMove({
      eventId: targetEventId,
      participantId,
      toDpIndex: toDpIndex ? Number(toDpIndex) : undefined,
      operatorName: operatorName || authCheck.user?.fullName || 'Petugas Pos DP',
    });

    if (result.blocked) {
      return NextResponse.json(
        {
          success: false,
          blocked: true,
          message: result.message,
          targetDp: result.targetDp,
        },
        { status: 409 } // Conflict: Kapasitas penuh (1 tim)
      );
    }

    if (!result.success) {
      return NextResponse.json(
        {
          success: false,
          blocked: false,
          message: result.message || 'Pemindahan pos DP ditolak oleh server.',
        },
        { status: 400 }
      );
    }

    return NextResponse.json({
      success: true,
      blocked: false,
      message: result.message,
      participant: result.participant,
      targetDp: result.targetDp,
      completedAt: result.completedAt || null,
      performanceDurationSec: result.performanceDurationSec ?? null,
    });
  } catch (error) {
    console.error('[API ATOMIC DP MOVE ERROR]', error);
    return NextResponse.json(
      { success: false, message: 'Gagal melakukan pemindahan pos DP.', error: error.message },
      { status: 500 }
    );
  }
}
