import { NextResponse } from 'next/server';
import { requireAdminPanitia } from '@/lib/auth';
import { purgeExpiredVoiceNotes } from '@/lib/voice-note-retention';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

function hasValidCronSecret(request) {
  const configuredSecret = process.env.CRON_SECRET || process.env.MAINTENANCE_SECRET || '';
  if (!configuredSecret) return false;
  const authHeader = request.headers.get('authorization') || '';
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  return bearerToken && bearerToken === configuredSecret;
}

async function handleCleanup(request) {
  if (!hasValidCronSecret(request)) {
    const auth = await requireAdminPanitia(request);
    if (!auth.authorized) {
      return auth.response;
    }
  }

  try {
    const result = await purgeExpiredVoiceNotes({ force: true });
    return NextResponse.json({
      success: true,
      retentionDays: 7,
      ...result,
    });
  } catch (error) {
    console.error('[API VOICE NOTE CLEANUP ERROR]', error);
    return NextResponse.json(
      { success: false, message: 'Gagal menjalankan pembersihan voice note kedaluwarsa.', error: error.message },
      { status: 500 }
    );
  }
}

export async function GET(request) {
  return handleCleanup(request);
}

export async function POST(request) {
  return handleCleanup(request);
}

