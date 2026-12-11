import { NextResponse } from 'next/server';
import { requireSuperAdmin } from '@/lib/auth';
import { resetAdminPanitiaPasswordBySuperAdmin } from '@/lib/password-reset-service';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function POST(request, context) {
  try {
    const authCheck = await requireSuperAdmin(request);
    if (!authCheck.authorized) return authCheck.response;

    const params = await context.params;
    const targetUserId = params?.id;
    const body = await request.json().catch(() => ({}));

    const result = await resetAdminPanitiaPasswordBySuperAdmin({
      targetUserId,
      newPassword: body.newPassword,
      actorUserId: authCheck.user?.userId || null,
    });

    return NextResponse.json({
      success: true,
      message: `Password Admin Panitia ${result.fullName || result.email} berhasil direset.`,
      result,
    });
  } catch (error) {
    console.error('[API POST SUPER ADMIN RESET PASSWORD ERROR]', error);
    return NextResponse.json(
      { success: false, message: error.message || 'Gagal mereset password akun Admin Panitia.' },
      { status: 400 }
    );
  }
}

