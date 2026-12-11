import { NextResponse } from 'next/server';
import { requirePeserta } from '@/lib/auth';
import {
  getOrInitContingentProfile,
  upsertContingentProfile,
  saveContingentProfileBatch,
} from '@/lib/peserta-service';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(request) {
  const auth = await requirePeserta(request);
  if (!auth.authorized) return auth.response;

  try {
    const data = await getOrInitContingentProfile(auth.user.userId);
    return NextResponse.json({ success: true, ...data });
  } catch (error) {
    console.error('[API GET PESERTA PROFILE ERROR]', error);
    return NextResponse.json(
      { success: false, message: 'Gagal memuat Profil Kontingen.', error: error.message },
      { status: 500 }
    );
  }
}

export async function PUT(request) {
  const auth = await requirePeserta(request);
  if (!auth.authorized) return auth.response;

  try {
    const contentType = request.headers.get('content-type') || '';

    if (contentType.includes('multipart/form-data')) {
      const formData = await request.formData();
      const profileRaw = formData.get('profile');
      const membersRaw = formData.get('members');
      const deletedRaw = formData.get('deletedIds');

      const profilePayload = profileRaw ? JSON.parse(String(profileRaw)) : {};
      const membersPayload = membersRaw ? JSON.parse(String(membersRaw)) : [];
      const deletedIds = deletedRaw ? JSON.parse(String(deletedRaw)) : [];

      const photoFilesMap = new Map();
      for (const [key, val] of formData.entries()) {
        if (key.startsWith('photo_') && val && typeof val.arrayBuffer === 'function' && val.size > 0) {
          if (val.size > 3 * 1024 * 1024) {
            return NextResponse.json(
              { success: false, message: 'Salah satu pas foto melebihi batas maksimal 3 MB.' },
              { status: 413 }
            );
          }
          photoFilesMap.set(key.slice('photo_'.length), val);
        }
      }

      const data = await saveContingentProfileBatch(auth.user.userId, {
        profilePayload,
        membersPayload,
        deletedIds,
        photoFilesMap,
      });

      return NextResponse.json({
        success: true,
        message: 'Profil Kontingen dan seluruh anggota berhasil disimpan sekaligus.',
        ...data,
      });
    }

    const body = await request.json();
    const data = await upsertContingentProfile(auth.user.userId, body);
    return NextResponse.json({
      success: true,
      message: 'Profil Kontingen berhasil disimpan.',
      ...data,
    });
  } catch (error) {
    console.error('[API PUT PESERTA PROFILE ERROR]', error);
    return NextResponse.json(
      { success: false, message: error.message || 'Gagal menyimpan Profil Kontingen.' },
      { status: 400 }
    );
  }
}

