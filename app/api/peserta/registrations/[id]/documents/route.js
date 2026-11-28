import { NextResponse } from 'next/server';
import { requirePeserta } from '@/lib/auth';
import {
  getParticipantOwnershipBrief,
  upsertRegistrationDocument,
  deleteRegistrationDocument,
} from '@/lib/peserta-service';
import { uploadParticipantDocument } from '@/lib/supabase';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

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

    const contentType = request.headers.get('content-type') || '';

    // Mode Cepat (Direct Signed Upload): file sudah diunggah langsung dari browser ke Supabase Storage,
    // backend hanya menyimpan metadata 1 baris DB secara ringan.
    if (contentType.includes('application/json')) {
      const body = await request.json();
      const requirementId = body?.requirementId ? String(body.requirementId) : null;
      const docType = String(body?.docType || 'DOKUMEN_EVENT').trim();
      const fileName = String(body?.fileName || 'berkas.pdf').trim();
      const fileSize = body?.fileSize
        ? String(body.fileSize)
        : formatBytes(Number(body?.fileSizeBytes || 0));
      const fileUrl = String(body?.fileUrl || '').trim();
      const storagePath = String(body?.storagePath || '').trim();

      if (!fileUrl || !storagePath) {
        return NextResponse.json(
          { success: false, message: 'Data fileUrl dan storagePath wajib disertakan.' },
          { status: 400 }
        );
      }

      const savedDoc = await upsertRegistrationDocument(
        auth.user.userId,
        participantId,
        {
          requirementId,
          docType,
          fileName,
          fileSize,
          fileUrl,
          storagePath,
        },
        { skipOwnershipCheck: true, fastReturn: true }
      );

      return NextResponse.json({
        success: true,
        message: `Berkas "${fileName}" berhasil diunggah.`,
        document: savedDoc,
      });
    }

    // Mode Fallback Multipart (dioptimalkan tanpa query detail berulang)
    const formData = await request.formData();
    const file = formData.get('file');
    const requirementId = formData.get('requirementId') ? String(formData.get('requirementId')) : null;
    const docType = String(formData.get('docType') || 'DOKUMEN_EVENT').trim();

    if (!file || typeof file.arrayBuffer !== 'function' || file.size === 0) {
      return NextResponse.json(
        { success: false, message: 'File berkas wajib dipilih.' },
        { status: 400 }
      );
    }
    if (file.size > 12 * 1024 * 1024) {
      return NextResponse.json(
        { success: false, message: 'Ukuran berkas melebihi batas maksimal 12 MB.' },
        { status: 413 }
      );
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const uploaded = await uploadParticipantDocument(buffer, {
      eventId: owner.eventId,
      participantId,
      docKey: requirementId || docType,
      originalName: file.name || 'berkas.pdf',
      mimeType: file.type || 'application/pdf',
    });

    if (!uploaded.success) {
      return NextResponse.json(
        { success: false, message: uploaded.error || 'Gagal mengunggah berkas ke storage.' },
        { status: 502 }
      );
    }

    const savedDoc = await upsertRegistrationDocument(
      auth.user.userId,
      participantId,
      {
        requirementId,
        docType,
        fileName: file.name || 'berkas.pdf',
        fileSize: formatBytes(file.size),
        fileUrl: uploaded.fileUrl,
        storagePath: uploaded.storagePath,
      },
      { skipOwnershipCheck: true, fastReturn: true }
    );

    return NextResponse.json({
      success: true,
      message: `Berkas "${file.name}" berhasil diunggah.`,
      document: savedDoc,
    });
  } catch (error) {
    console.error('[API POST REGISTRATION DOCUMENT ERROR]', error);
    return NextResponse.json(
      { success: false, message: error.message || 'Gagal mengunggah berkas.' },
      { status: 400 }
    );
  }
}

export async function DELETE(request, context) {
  const auth = await requirePeserta(request);
  if (!auth.authorized) return auth.response;

  try {
    const params = await context.params;
    const participantId = params?.id;
    const { searchParams } = new URL(request.url);
    const documentId = searchParams.get('documentId');
    if (!documentId) {
      return NextResponse.json(
        { success: false, message: 'documentId wajib disertakan.' },
        { status: 400 }
      );
    }

    const deleted = await deleteRegistrationDocument(
      auth.user.userId,
      participantId,
      documentId,
      { fastReturn: true }
    );
    return NextResponse.json({
      success: true,
      message: 'Berkas berhasil dihapus.',
      deleted,
    });
  } catch (error) {
    console.error('[API DELETE REGISTRATION DOCUMENT ERROR]', error);
    return NextResponse.json(
      { success: false, message: error.message || 'Gagal menghapus berkas.' },
      { status: 400 }
    );
  }
}
