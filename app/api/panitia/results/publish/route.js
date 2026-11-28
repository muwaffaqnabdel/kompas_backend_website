import { NextResponse } from 'next/server';
import { requireAdminPanitia } from '@/lib/auth';
import { publishPanitiaEventResults } from '@/lib/peserta-service';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function POST(request) {
  try {
    const body = await request.json();
    const { eventId, resultsPublished = true } = body || {};

    const authCheck = await requireAdminPanitia(request, eventId || null);
    if (!authCheck.authorized) return authCheck.response;

    const targetEventId = authCheck.targetEventId || eventId;
    if (!targetEventId) {
      return NextResponse.json(
        { success: false, message: 'Target Event ID wajib disertakan.' },
        { status: 400 }
      );
    }

    const updated = await publishPanitiaEventResults(
      targetEventId,
      Boolean(resultsPublished),
      authCheck.user.userId
    );

    return NextResponse.json({
      success: true,
      event: updated,
      message: updated.resultsPublished
        ? `Hasil resmi "${updated.name}" berhasil dipublikasikan ke seluruh peserta.`
        : `Publikasi hasil "${updated.name}" ditarik kembali ke mode draft panitia.`,
    });
  } catch (error) {
    console.error('[API POST PANITIA RESULTS PUBLISH ERROR]', error);
    return NextResponse.json(
      { success: false, message: error.message || 'Gagal mengubah status publikasi hasil.', error: error.message },
      { status: 500 }
    );
  }
}

