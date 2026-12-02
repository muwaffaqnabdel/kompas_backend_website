import { NextResponse } from 'next/server';
import crypto from 'crypto';
import prisma from '@/lib/prisma';
import { requireSuperAdmin } from '@/lib/auth';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

let tableReady = false;

async function ensureInquiryTable() {
  if (tableReady) return;
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "OrganizerInquiry" (
      "id" TEXT PRIMARY KEY,
      "referenceCode" TEXT UNIQUE NOT NULL,
      "name" TEXT NOT NULL,
      "email" TEXT NOT NULL,
      "phone" TEXT NOT NULL,
      "organization" TEXT NOT NULL,
      "targetDate" TEXT,
      "estimatedTeams" TEXT,
      "message" TEXT,
      "status" TEXT NOT NULL DEFAULT 'NEW',
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
  tableReady = true;
}

function generateReferenceCode() {
  const now = new Date();
  const yymmdd =
    String(now.getFullYear()).slice(-2) +
    String(now.getMonth() + 1).padStart(2, '0') +
    String(now.getDate()).padStart(2, '0');
  const rand = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `INQ-${yymmdd}-${rand}`;
}

export async function POST(request) {
  try {
    const body = await request.json();
    const name = String(body?.name || '').trim();
    const email = String(body?.email || '').trim().toLowerCase();
    const phone = String(body?.phone || '').trim();
    const organization = String(body?.organization || '').trim();
    const targetDate = String(body?.targetDate || '').trim();
    const estimatedTeams = String(body?.estimatedTeams || '32').trim();
    const message = String(body?.message || '').trim();

    if (name.length < 2) {
      return NextResponse.json(
        { success: false, message: 'Nama lengkap penyelenggara / PIC wajib diisi.' },
        { status: 400 }
      );
    }

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json(
        { success: false, message: 'Format email resmi tidak valid.' },
        { status: 400 }
      );
    }

    if (phone.length < 8) {
      return NextResponse.json(
        { success: false, message: 'Nomor WhatsApp aktif wajib diisi dengan benar.' },
        { status: 400 }
      );
    }

    if (organization.length < 2) {
      return NextResponse.json(
        { success: false, message: 'Nama organisasi / instansi / sekolah wajib diisi.' },
        { status: 400 }
      );
    }

    await ensureInquiryTable();

    const id = crypto.randomUUID();
    const referenceCode = generateReferenceCode();

    await prisma.$executeRaw`
      INSERT INTO "OrganizerInquiry" (
        "id", "referenceCode", "name", "email", "phone",
        "organization", "targetDate", "estimatedTeams", "message", "status", "createdAt"
      ) VALUES (
        ${id}, ${referenceCode}, ${name}, ${email}, ${phone},
        ${organization}, ${targetDate || null}, ${estimatedTeams || null}, ${message || null}, 'NEW', NOW()
      )
    `;

    return NextResponse.json(
      {
        success: true,
        message: 'Permintaan konsultasi berhasil dicatat oleh tim KOMPAS.',
        inquiry: {
          id,
          referenceCode,
          name,
          email,
          phone,
          organization,
          targetDate: targetDate || null,
          estimatedTeams,
          status: 'NEW',
        },
      },
      { status: 201 }
    );
  } catch (error) {
    console.error('[API POST INQUIRIES ERROR]', error);
    return NextResponse.json(
      {
        success: false,
        message: 'Gagal menyimpan permintaan konsultasi. Silakan coba beberapa saat lagi.',
      },
      { status: 500 }
    );
  }
}

export async function GET(request) {
  const authCheck = await requireSuperAdmin(request);
  if (!authCheck.authorized) {
    return authCheck.response;
  }

  try {
    await ensureInquiryTable();
    const rows = await prisma.$queryRaw`
      SELECT "id", "referenceCode", "name", "email", "phone", "organization",
             "targetDate", "estimatedTeams", "message", "status", "createdAt"
      FROM "OrganizerInquiry"
      ORDER BY "createdAt" DESC
      LIMIT 100
    `;

    return NextResponse.json({
      success: true,
      inquiries: rows,
    });
  } catch (error) {
    console.error('[API GET INQUIRIES ERROR]', error);
    return NextResponse.json(
      { success: false, message: 'Gagal memuat daftar permintaan penyelenggara.' },
      { status: 500 }
    );
  }
}

