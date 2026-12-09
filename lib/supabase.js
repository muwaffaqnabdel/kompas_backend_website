import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://qvuqdeloxrsaggseijhz.supabase.co';
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

// Public client for anonymous/client-side access
export const supabase = createClient(supabaseUrl, supabaseAnonKey);

// Admin client with full privileges (service role) - only use on server side
export const supabaseAdmin = supabaseServiceKey
  ? createClient(supabaseUrl, supabaseServiceKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    })
  : supabase;

const VOICE_NOTES_BUCKET = process.env.SUPABASE_VOICE_BUCKET || 'juri-voice-notes';
const PESERTA_ASSETS_BUCKET = process.env.SUPABASE_PESERTA_BUCKET || 'peserta-assets';

/**
 * Mengunggah file audio rekaman asli Dewan Juri ke Supabase Storage (bucket publik `juri-voice-notes`).
 * Otomatis membuat bucket jika belum ada agar peserta & pelatih dapat memutar ulang audio asli.
 */
export async function uploadJuriVoiceNote(
  audioBuffer,
  { eventId = 'event', participantId = 'participant', juriId = 'juri', mimeType = 'audio/webm' }
) {
  if (!supabaseUrl || (!supabaseServiceKey && !supabaseAnonKey)) {
    return {
      success: false,
      audioStorageUrl: null,
      error: 'Konfigurasi Supabase Storage belum lengkap.',
    };
  }

  const cleanMime = String(mimeType || 'audio/webm').split(';')[0].trim();
  const ext = cleanMime.includes('ogg')
    ? 'ogg'
    : cleanMime.includes('mp4') || cleanMime.includes('m4a')
    ? 'm4a'
    : cleanMime.includes('mpeg') || cleanMime.includes('mp3')
    ? 'mp3'
    : cleanMime.includes('wav')
    ? 'wav'
    : 'webm';

  const safeEvent = String(eventId).replace(/[^a-zA-Z0-9_-]/g, '');
  const safeParticipant = String(participantId).replace(/[^a-zA-Z0-9_-]/g, '');
  const safeJuri = String(juriId).replace(/[^a-zA-Z0-9_-]/g, '');
  const storagePath = `${safeEvent}/${safeParticipant}/${safeJuri}_${Date.now()}.${ext}`;

  const tryUpload = async () =>
    supabaseAdmin.storage.from(VOICE_NOTES_BUCKET).upload(storagePath, audioBuffer, {
      contentType: cleanMime,
      upsert: true,
    });

  try {
    let { error: uploadError } = await tryUpload();

    if (uploadError && /not found|does not exist/i.test(uploadError.message || '')) {
      await supabaseAdmin.storage.createBucket(VOICE_NOTES_BUCKET, {
        public: true,
        fileSizeLimit: 26214400, // 25 MB
      });
      const retry = await tryUpload();
      uploadError = retry.error;
    }

    if (uploadError) {
      throw uploadError;
    }

    const { data: pubData } = supabaseAdmin.storage
      .from(VOICE_NOTES_BUCKET)
      .getPublicUrl(storagePath);

    return {
      success: true,
      audioStorageUrl: pubData?.publicUrl || null,
      storagePath,
    };
  } catch (error) {
    console.error('[SUPABASE VOICE UPLOAD ERROR]', error);
    return {
      success: false,
      audioStorageUrl: null,
      error: error.message || 'Gagal mengunggah audio ke Supabase Storage.',
    };
  }
}

async function ensureUploadToBucket(bucketName, storagePath, fileBuffer, contentType, maxLimitBytes = 15728640) {
  const tryUpload = async () =>
    supabaseAdmin.storage.from(bucketName).upload(storagePath, fileBuffer, {
      contentType,
      upsert: true,
    });

  let { error: uploadError } = await tryUpload();

  if (uploadError && /not found|does not exist/i.test(uploadError.message || '')) {
    await supabaseAdmin.storage.createBucket(bucketName, {
      public: true,
      fileSizeLimit: maxLimitBytes,
    });
    const retry = await tryUpload();
    uploadError = retry.error;
  }

  if (uploadError) throw uploadError;

  const { data: pubData } = supabaseAdmin.storage.from(bucketName).getPublicUrl(storagePath);
  return pubData?.publicUrl || null;
}

/**
 * Unggah pas foto anggota ke bucket publik `peserta-assets`.
 * Menggunakan path deterministik per memberId dengan upsert agar penggantian foto tidak menyisakan file sampah.
 */
export async function uploadMemberPhoto(
  fileBuffer,
  { userId = 'user', memberId = 'member', mimeType = 'image/webp' }
) {
  if (!supabaseUrl || (!supabaseServiceKey && !supabaseAnonKey)) {
    return { success: false, photoUrl: null, storagePath: null, error: 'Konfigurasi Supabase Storage belum lengkap.' };
  }

  const cleanMime = String(mimeType || 'image/webp').split(';')[0].trim().toLowerCase();
  const ext = cleanMime.includes('png') ? 'png' : cleanMime.includes('jpeg') || cleanMime.includes('jpg') ? 'jpg' : 'webp';
  const safeUser = String(userId).replace(/[^a-zA-Z0-9_-]/g, '');
  const safeMember = String(memberId).replace(/[^a-zA-Z0-9_-]/g, '');
  const storagePath = `member-photos/${safeUser}/${safeMember}.${ext}`;

  try {
    const publicUrl = await ensureUploadToBucket(PESERTA_ASSETS_BUCKET, storagePath, fileBuffer, cleanMime, 15728640);
    return {
      success: true,
      photoUrl: publicUrl ? `${publicUrl}?v=${Date.now()}` : null,
      storagePath,
    };
  } catch (error) {
    console.error('[SUPABASE MEMBER PHOTO UPLOAD ERROR]', error);
    return {
      success: false,
      photoUrl: null,
      storagePath: null,
      error: error.message || 'Gagal mengunggah pas foto ke Supabase Storage.',
    };
  }
}

/**
 * Unggah berkas persyaratan khusus event milik peserta (PDF, DOC, DOCX, gambar) ke `peserta-assets`.
 */
export async function uploadParticipantDocument(
  fileBuffer,
  { eventId = 'event', participantId = 'part', docKey = 'doc', originalName = 'document.pdf', mimeType = 'application/pdf' }
) {
  if (!supabaseUrl || (!supabaseServiceKey && !supabaseAnonKey)) {
    return { success: false, fileUrl: null, storagePath: null, error: 'Konfigurasi Supabase Storage belum lengkap.' };
  }

  const cleanMime = String(mimeType || 'application/octet-stream').split(';')[0].trim();
  const rawExt = String(originalName || '').includes('.')
    ? String(originalName).split('.').pop().toLowerCase().replace(/[^a-z0-9]/g, '')
    : 'pdf';
  const ext = rawExt || 'pdf';
  const safeEvent = String(eventId).replace(/[^a-zA-Z0-9_-]/g, '');
  const safeParticipant = String(participantId).replace(/[^a-zA-Z0-9_-]/g, '');
  const safeKey = String(docKey).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || 'doc';
  const storagePath = `participant-docs/${safeEvent}/${safeParticipant}/${safeKey}_${Date.now()}.${ext}`;

  try {
    const publicUrl = await ensureUploadToBucket(PESERTA_ASSETS_BUCKET, storagePath, fileBuffer, cleanMime, 15728640);
    return {
      success: true,
      fileUrl: publicUrl,
      storagePath,
    };
  } catch (error) {
    console.error('[SUPABASE PARTICIPANT DOC UPLOAD ERROR]', error);
    return {
      success: false,
      fileUrl: null,
      storagePath: null,
      error: error.message || 'Gagal mengunggah berkas pendaftaran ke Supabase Storage.',
    };
  }
}

export async function createParticipantDocumentSignedUpload({
  eventId = 'event',
  participantId = 'part',
  docKey = 'doc',
  originalName = 'document.pdf',
}) {
  if (!supabaseUrl || (!supabaseServiceKey && !supabaseAnonKey)) {
    return { success: false, error: 'Konfigurasi Supabase Storage belum lengkap.' };
  }

  const rawExt = String(originalName || '').includes('.')
    ? String(originalName).split('.').pop().toLowerCase().replace(/[^a-z0-9]/g, '')
    : 'pdf';
  const ext = rawExt || 'pdf';
  const safeEvent = String(eventId).replace(/[^a-zA-Z0-9_-]/g, '');
  const safeParticipant = String(participantId).replace(/[^a-zA-Z0-9_-]/g, '');
  const safeKey = String(docKey).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || 'doc';
  const storagePath = `participant-docs/${safeEvent}/${safeParticipant}/${safeKey}_${Date.now()}.${ext}`;

  const tryCreateSigned = async () =>
    supabaseAdmin.storage
      .from(PESERTA_ASSETS_BUCKET)
      .createSignedUploadUrl(storagePath, { upsert: true });

  try {
    let { data, error } = await tryCreateSigned();
    if (error && /not found|does not exist/i.test(error.message || '')) {
      await supabaseAdmin.storage.createBucket(PESERTA_ASSETS_BUCKET, {
        public: true,
        fileSizeLimit: 15728640,
      });
      const retry = await tryCreateSigned();
      data = retry.data;
      error = retry.error;
    }

    if (error || !data?.signedUrl) {
      throw error || new Error('Gagal membuat signed upload URL.');
    }

    const { data: pubData } = supabaseAdmin.storage
      .from(PESERTA_ASSETS_BUCKET)
      .getPublicUrl(storagePath);

    return {
      success: true,
      signedUrl: data.signedUrl,
      token: data.token || null,
      storagePath,
      fileUrl: pubData?.publicUrl || null,
    };
  } catch (error) {
    console.error('[SUPABASE SIGNED UPLOAD URL ERROR]', error);
    return {
      success: false,
      error: error.message || 'Gagal menyiapkan upload langsung ke storage.',
    };
  }
}

export async function uploadEventJuknis(
  fileBuffer,
  { eventId = 'event', originalName = 'juknis.pdf', mimeType = 'application/pdf' }
) {
  if (!supabaseUrl || (!supabaseServiceKey && !supabaseAnonKey)) {
    return { success: false, fileUrl: null, storagePath: null, error: 'Konfigurasi Supabase Storage belum lengkap.' };
  }

  const cleanMime = String(mimeType || 'application/octet-stream').split(';')[0].trim();
  const rawExt = String(originalName || '').includes('.')
    ? String(originalName).split('.').pop().toLowerCase().replace(/[^a-z0-9]/g, '')
    : 'pdf';
  const ext = rawExt || 'pdf';
  const safeEvent = String(eventId).replace(/[^a-zA-Z0-9_-]/g, '');
  const storagePath = `event-juknis/${safeEvent}/juknis_${Date.now()}.${ext}`;

  try {
    const publicUrl = await ensureUploadToBucket(PESERTA_ASSETS_BUCKET, storagePath, fileBuffer, cleanMime, 15728640);
    return {
      success: true,
      fileUrl: publicUrl,
      storagePath,
    };
  } catch (error) {
    console.error('[SUPABASE EVENT JUKNIS UPLOAD ERROR]', error);
    return {
      success: false,
      fileUrl: null,
      storagePath: null,
      error: error.message || 'Gagal mengunggah file Juknis ke Supabase Storage.',
    };
  }
}

export async function createEventJuknisSignedUpload({
  eventId = 'event',
  originalName = 'juknis.pdf',
}) {
  if (!supabaseUrl || (!supabaseServiceKey && !supabaseAnonKey)) {
    return { success: false, error: 'Konfigurasi Supabase Storage belum lengkap.' };
  }

  const rawExt = String(originalName || '').includes('.')
    ? String(originalName).split('.').pop().toLowerCase().replace(/[^a-z0-9]/g, '')
    : 'pdf';
  const ext = rawExt || 'pdf';
  const safeEvent = String(eventId).replace(/[^a-zA-Z0-9_-]/g, '');
  const storagePath = `event-juknis/${safeEvent}/juknis_${Date.now()}.${ext}`;

  const tryCreateSigned = async () =>
    supabaseAdmin.storage
      .from(PESERTA_ASSETS_BUCKET)
      .createSignedUploadUrl(storagePath, { upsert: true });

  try {
    let { data, error } = await tryCreateSigned();
    if (error && /not found|does not exist/i.test(error.message || '')) {
      await supabaseAdmin.storage.createBucket(PESERTA_ASSETS_BUCKET, {
        public: true,
        fileSizeLimit: 15728640,
      });
      const retry = await tryCreateSigned();
      data = retry.data;
      error = retry.error;
    }

    if (error || !data?.signedUrl) {
      throw error || new Error('Gagal membuat signed upload URL untuk Juknis.');
    }

    const { data: pubData } = supabaseAdmin.storage
      .from(PESERTA_ASSETS_BUCKET)
      .getPublicUrl(storagePath);

    return {
      success: true,
      signedUrl: data.signedUrl,
      token: data.token || null,
      storagePath,
      fileUrl: pubData?.publicUrl || null,
    };
  } catch (error) {
    console.error('[SUPABASE JUKNIS SIGNED UPLOAD URL ERROR]', error);
    return {
      success: false,
      error: error.message || 'Gagal menyiapkan upload Juknis langsung ke storage.',
    };
  }
}

export async function uploadEventBanner(
  fileBuffer,
  { eventId = 'event', originalName = 'banner.jpg', mimeType = 'image/jpeg' }
) {
  if (!supabaseUrl || (!supabaseServiceKey && !supabaseAnonKey)) {
    return { success: false, fileUrl: null, storagePath: null, error: 'Konfigurasi Supabase Storage belum lengkap.' };
  }

  const cleanMime = String(mimeType || 'image/jpeg').split(';')[0].trim().toLowerCase();
  const ext = cleanMime.includes('png')
    ? 'png'
    : cleanMime.includes('webp')
    ? 'webp'
    : 'jpg';
  const safeEvent = String(eventId).replace(/[^a-zA-Z0-9_-]/g, '');
  const storagePath = `event-banners/${safeEvent}/banner_${Date.now()}.${ext}`;

  try {
    const publicUrl = await ensureUploadToBucket(PESERTA_ASSETS_BUCKET, storagePath, fileBuffer, cleanMime, 10485760);
    return {
      success: true,
      fileUrl: publicUrl,
      storagePath,
    };
  } catch (error) {
    console.error('[SUPABASE EVENT BANNER UPLOAD ERROR]', error);
    return {
      success: false,
      fileUrl: null,
      storagePath: null,
      error: error.message || 'Gagal mengunggah banner event ke Supabase Storage.',
    };
  }
}

export async function createEventBannerSignedUpload({
  eventId = 'event',
  originalName = 'banner.jpg',
}) {
  if (!supabaseUrl || (!supabaseServiceKey && !supabaseAnonKey)) {
    return { success: false, error: 'Konfigurasi Supabase Storage belum lengkap.' };
  }

  const rawExt = String(originalName || '').includes('.')
    ? String(originalName).split('.').pop().toLowerCase().replace(/[^a-z0-9]/g, '')
    : 'jpg';
  const ext = ['jpg', 'jpeg', 'png', 'webp'].includes(rawExt) ? rawExt : 'jpg';
  const safeEvent = String(eventId).replace(/[^a-zA-Z0-9_-]/g, '');
  const storagePath = `event-banners/${safeEvent}/banner_${Date.now()}.${ext}`;

  const tryCreateSigned = async () =>
    supabaseAdmin.storage
      .from(PESERTA_ASSETS_BUCKET)
      .createSignedUploadUrl(storagePath, { upsert: true });

  try {
    let { data, error } = await tryCreateSigned();
    if (error && /not found|does not exist/i.test(error.message || '')) {
      await supabaseAdmin.storage.createBucket(PESERTA_ASSETS_BUCKET, {
        public: true,
        fileSizeLimit: 15728640,
      });
      const retry = await tryCreateSigned();
      data = retry.data;
      error = retry.error;
    }

    if (error || !data?.signedUrl) {
      throw error || new Error('Gagal membuat signed upload URL untuk banner.');
    }

    const { data: pubData } = supabaseAdmin.storage
      .from(PESERTA_ASSETS_BUCKET)
      .getPublicUrl(storagePath);

    return {
      success: true,
      signedUrl: data.signedUrl,
      token: data.token || null,
      storagePath,
      fileUrl: pubData?.publicUrl || null,
    };
  } catch (error) {
    console.error('[SUPABASE BANNER SIGNED UPLOAD URL ERROR]', error);
    return {
      success: false,
      error: error.message || 'Gagal menyiapkan upload banner langsung ke storage.',
    };
  }
}

export async function deletePesertaStorageFile(storagePath) {
  if (!storagePath) return;
  try {
    await supabaseAdmin.storage.from(PESERTA_ASSETS_BUCKET).remove([storagePath]);
  } catch (err) {
    console.warn('[SUPABASE DELETE FILE WARN]', err?.message);
  }
}

/**
 * Mengekstrak path objek di bucket `juri-voice-notes` dari public URL Supabase Storage.
 */
export function extractVoiceNoteStoragePath(audioUrlOrPath) {
  const raw = String(audioUrlOrPath || '').trim();
  if (!raw) return null;

  const clean = raw.split('?')[0].split('#')[0];
  const publicMarker = `/object/public/${VOICE_NOTES_BUCKET}/`;
  const idxPublic = clean.indexOf(publicMarker);
  if (idxPublic !== -1) {
    return decodeURIComponent(clean.slice(idxPublic + publicMarker.length));
  }

  const signMarker = `/object/sign/${VOICE_NOTES_BUCKET}/`;
  const idxSign = clean.indexOf(signMarker);
  if (idxSign !== -1) {
    return decodeURIComponent(clean.slice(idxSign + signMarker.length));
  }

  if (!/^https?:\/\//i.test(clean) && !clean.startsWith('/')) {
    return clean;
  }

  return null;
}

/**
 * Menghapus daftar file voice note juri dari Supabase Storage bucket `juri-voice-notes`.
 */
export async function deleteJuriVoiceNotes(urlsOrPaths = []) {
  const uniquePaths = [
    ...new Set(
      (Array.isArray(urlsOrPaths) ? urlsOrPaths : [urlsOrPaths])
        .map((item) => extractVoiceNoteStoragePath(item))
        .filter(Boolean)
    ),
  ];

  if (uniquePaths.length === 0) {
    return { success: true, deletedCount: 0, deletedPaths: [], error: null };
  }

  if (!supabaseUrl || (!supabaseServiceKey && !supabaseAnonKey)) {
    return {
      success: false,
      deletedCount: 0,
      deletedPaths: [],
      error: 'Konfigurasi Supabase Storage belum lengkap.',
    };
  }

  try {
    const deletedPaths = [];
    for (let i = 0; i < uniquePaths.length; i += 100) {
      const batch = uniquePaths.slice(i, i + 100);
      const { error } = await supabaseAdmin.storage.from(VOICE_NOTES_BUCKET).remove(batch);
      if (error) {
        throw error;
      }
      deletedPaths.push(...batch);
    }

    return {
      success: true,
      deletedCount: deletedPaths.length,
      deletedPaths,
      error: null,
    };
  } catch (error) {
    console.warn('[SUPABASE VOICE DELETE WARN]', error?.message || error);
    return {
      success: false,
      deletedCount: 0,
      deletedPaths: [],
      error: error?.message || 'Gagal menghapus audio dari Supabase Storage.',
    };
  }
}

export async function deleteJuriVoiceNote(urlOrPath) {
  return deleteJuriVoiceNotes([urlOrPath]);
}

export default supabase;
