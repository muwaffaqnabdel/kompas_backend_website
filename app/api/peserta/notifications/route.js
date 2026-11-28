import { NextResponse } from 'next/server';
import { requirePeserta } from '@/lib/auth';
import { getPesertaNotifications } from '@/lib/peserta-service';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(request) {
  const auth = await requirePeserta(request);
  if (!auth.authorized) return auth.response;

  try {
    const data = await getPesertaNotifications(auth.user.userId);
    return NextResponse.json({
      success: true,
      notifications: data.notifications,
      total: data.notifications.length,
    });
  } catch (error) {
    console.error('[API GET PESERTA NOTIFICATIONS ERROR]', error);
    return NextResponse.json(
      { success: false, message: 'Gagal memuat notifikasi peserta.', error: error.message },
      { status: 500 }
    );
  }
}

