import { NextResponse } from 'next/server';
import { requireAdminPanitia } from '@/lib/auth';
import { updateEvent } from '@/lib/data-service';
import { createEventBannerSignedUpload, uploadEventBanner } from '@/lib/supabase';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const MAX_BANNER_BYTES = 10 * 1024 * 1024; // 10 MB

export async function POST(request) {
  try {
    const contentType = request.headers.get('content-type') || '';

    // 1. JSON mode: create signed upload URL OR persist uploaded bannerUrl to DB
    if (contentType.includes('application/json')) {
      const body = await request.json();
      const { action = 'save', eventId, fileName, bannerUrl } = body || {};

      const authCheck = await requireAdminPanitia(request, eventId || null);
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
        const signed = await createEventBannerSignedUpload({
          eventId: targetEventId,
          originalName: fileName || 'banner.jpg',
        });

        if (!signed.success) {
          return NextResponse.json(
            { success: false, message: signed.error || 'Gagal menyiapkan tautan unggah banner.' },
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

      if (!bannerUrl) {
        return NextResponse.json(
          { success: false, message: 'URL banner tidak boleh kosong.' },
          { status: 400 }
        );
      }

      const updated = await updateEvent(
        targetEventId,
        { bannerUrl: String(bannerUrl).trim() },
        authCheck.user.userId
      );

      return NextResponse.json({
        success: true,
        message: 'Banner event berhasil disimpan ke Supabase.',
        bannerUrl: updated.bannerUrl,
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
        { success: false, message: 'File gambar banner wajib dipilih.' },
        { status: 400 }
      );
    }

    if (file.size > MAX_BANNER_BYTES) {
      return NextResponse.json(
        { success: false, message: 'Ukuran gambar banner maksimal 10 MB.' },
        { status: 400 }
      );
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const uploaded = await uploadEventBanner(buffer, {
      eventId: targetEventId,
      originalName: file.name || 'banner.jpg',
      mimeType: file.type || 'image/jpeg',
    });

    if (!uploaded.success || !uploaded.fileUrl) {
      return NextResponse.json(
        { success: false, message: uploaded.error || 'Gagal mengunggah banner event.' },
        { status: 500 }
      );
    }

    const updated = await updateEvent(
      targetEventId,
      { bannerUrl: uploaded.fileUrl },
      authCheck.user.userId
    );

    return NextResponse.json({
      success: true,
      message: 'Banner event berhasil diunggah ke Supabase Storage.',
      bannerUrl: updated.bannerUrl,
      event: updated,
    });
  } catch (error) {
    console.error('[API POST PANITIA BANNER ERROR]', error);
    return NextResponse.json(
      { success: false, message: error.message || 'Gagal mengunggah banner event.' },
      { status: 500 }
    );
  }
}

