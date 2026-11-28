import { NextResponse } from 'next/server';
import { requirePeserta } from '@/lib/auth';
import { getParticipantOwnershipBrief } from '@/lib/peserta-service';
import { createParticipantDocumentSignedUpload } from '@/lib/supabase';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

/**
 * POST /api/peserta/registrations/[id]/documents/signed-url
 * Mengeluarkan signed upload URL Supabase Storage agar browser dapat mengunggah file
 * langsung ke Storage tanpa double-upload melewati server Next.js.
 */
export async function POST(request, context) {
  const auth = await requirePeserta(request);
  if (!auth.authorized) return auth.response;

  try {
    const params = await context.params;
    const participantId = params?.id;
    const owner = await getParticipantOwnershipBrief(auth.user.userId, participantId);
    if (!owner) {
      return NextResponse.json(
        { success: false, message: 'Data pendaftaran tidak ditemukan atau bukan milik akun Anda.' },
        { status: 404 }
      );
    }

    const body = await request.json();
    const fileName = String(body?.fileName || 'berkas.pdf').trim();
    const fileSizeBytes = Number(body?.fileSizeBytes || 0);
    const requirementId = body?.requirementId ? String(body.requirementId) : null;
    const docType = String(body?.docType || 'DOKUMEN_EVENT').trim();

    if (fileSizeBytes > 12 * 1024 * 1024) {
      return NextResponse.json(
        { success: false, message: 'Ukuran berkas melebihi batas maksimal 12 MB.' },
        { status: 413 }
      );
    }

    const signed = await createParticipantDocumentSignedUpload({
      eventId: owner.eventId,
      participantId,
      docKey: requirementId || docType,
      originalName: fileName,
    });

    if (!signed.success) {
      return NextResponse.json(
        { success: false, message: signed.error || 'Gagal menyiapkan upload langsung.' },
        { status: 502 }
      );
    }

    return NextResponse.json({
      success: true,
      signedUrl: signed.signedUrl,
      token: signed.token,
      storagePath: signed.storagePath,
      fileUrl: signed.fileUrl,
    });
  } catch (error) {
    console.error('[API POST DOCUMENT SIGNED URL ERROR]', error);
    return NextResponse.json(
      { success: false, message: error.message || 'Gagal menyiapkan upload berkas.' },
      { status: 400 }
    );
  }
}

