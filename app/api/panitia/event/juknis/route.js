import { NextResponse } from 'next/server';
import { requireAdminPanitia } from '@/lib/auth';
import { updateEvent } from '@/lib/data-service';
import { createEventJuknisSignedUpload, uploadEventJuknis } from '@/lib/supabase';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const MAX_JUKNIS_BYTES = 15 * 1024 * 1024; // 15 MB

export async function POST(request) {
  try {
    const contentType = request.headers.get('content-type') || '';

    // 1. JSON mode: create signed upload URL OR save uploaded Juknis URL to DB
    if (contentType.includes('application/json')) {
      const body = await request.json();
      const { action = 'save', eventId, fileName, juknisUrl, juknisName } = body || {};

      const authCheck = await requireAdminPanitia(request, eventId);
      if (!authCheck.authorized) {
        return authCheck.response;
      }

      const targetEventId = authCheck.targetEventId || eventId;
      if (!targetEventId) {
        return NextResponse.json(
          { success: false, message: 'Event ID wajib disertakan.' },
          { status: 400 }
        );
      }

      if (action === 'signed-url') {
        const signed = await createEventJuknisSignedUpload({
          eventId: targetEventId,
          originalName: fileName || 'juknis.pdf',
        });

        if (!signed.success) {
          return NextResponse.json(
            { success: false, message: signed.error || 'Gagal menyiapkan tautan unggah.' },
            { status: 500 }
          );
        }

        return NextResponse.json({
          success: true,
          signedUrl: signed.signedUrl,
          token: signed.token,
          storagePath: signed.storagePath,
          fileUrl: signed.fileUrl,
        });
      }

      // action === 'save'
      if (!juknisUrl) {
        return NextResponse.json(
          { success: false, message: 'URL file Juknis tidak boleh kosong.' },
          { status: 400 }
        );
      }

      const updated = await updateEvent(
        targetEventId,
        {
          juknisUrl: String(juknisUrl).trim(),
          juknisName: String(juknisName || fileName || 'Petunjuk Teknis (Juknis) Resmi').trim(),
        },
        authCheck.user.userId
      );

      return NextResponse.json({
        success: true,
        message: 'File Juknis resmi berhasil disimpan.',
        juknisUrl: updated.juknisUrl,
        juknisName: updated.juknisName,
        event: updated,
      });
    }

    // 2. Multipart fallback upload
    const formData = await request.formData();
    const eventId = formData.get('eventId');
    const file = formData.get('file');

    const authCheck = await requireAdminPanitia(request, eventId ? String(eventId) : null);
    if (!authCheck.authorized) {
      return authCheck.response;
    }

    const targetEventId = authCheck.targetEventId || (eventId ? String(eventId) : null);
    if (!targetEventId) {
      return NextResponse.json(
        { success: false, message: 'Event ID wajib disertakan.' },
        { status: 400 }
      );
    }

    if (!file || typeof file.arrayBuffer !== 'function') {
      return NextResponse.json(
        { success: false, message: 'File Juknis wajib dipilih.' },
        { status: 400 }
      );
    }

    if (file.size > MAX_JUKNIS_BYTES) {
      return NextResponse.json(
        { success: false, message: 'Ukuran file Juknis maksimal 15 MB.' },
        { status: 400 }
      );
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const uploaded = await uploadEventJuknis(buffer, {
      eventId: targetEventId,
      originalName: file.name || 'juknis.pdf',
      mimeType: file.type || 'application/pdf',
    });

    if (!uploaded.success || !uploaded.fileUrl) {
      return NextResponse.json(
        { success: false, message: uploaded.error || 'Gagal mengunggah file Juknis.' },
        { status: 500 }
      );
    }

    const updated = await updateEvent(
      targetEventId,
      {
        juknisUrl: uploaded.fileUrl,
        juknisName: file.name || 'Petunjuk Teknis (Juknis) Resmi',
      },
      authCheck.user.userId
    );

    return NextResponse.json({
      success: true,
      message: 'File Juknis resmi berhasil diunggah dan dipublikasikan.',
      juknisUrl: updated.juknisUrl,
      juknisName: updated.juknisName,
      event: updated,
    });
  } catch (error) {
    console.error('[API POST PANITIA JUKNIS ERROR]', error);
    return NextResponse.json(
      { success: false, message: error.message || 'Gagal mengunggah file Juknis.' },
      { status: 500 }
    );
  }
}

export async function DELETE(request) {
  try {
    const { searchParams } = new URL(request.url);
    const eventId = searchParams.get('eventId');

    const authCheck = await requireAdminPanitia(request, eventId);
    if (!authCheck.authorized) {
      return authCheck.response;
    }

    const targetEventId = authCheck.targetEventId || eventId;
    if (!targetEventId) {
      return NextResponse.json(
        { success: false, message: 'Event ID wajib disertakan.' },
        { status: 400 }
      );
    }

    const updated = await updateEvent(
      targetEventId,
      { juknisUrl: null, juknisName: null },
      authCheck.user.userId
    );

    return NextResponse.json({
      success: true,
      message: 'File Juknis berhasil dihapus dari event.',
      event: updated,
    });
  } catch (error) {
    console.error('[API DELETE PANITIA JUKNIS ERROR]', error);
    return NextResponse.json(
      { success: false, message: error.message || 'Gagal menghapus file Juknis.' },
      { status: 500 }
    );
  }
}

