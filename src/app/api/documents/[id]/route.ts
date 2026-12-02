import { Readable } from 'node:stream';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { canAccess, getSession } from '@/lib/auth';
import { downloadFromGoogleDrive, getGoogleDriveFileId } from '@/lib/google-drive';
import { supabaseAdmin } from '@/lib/db';

const documentIdSchema = z.string().uuid();

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: 'Non authentifié' }, { status: 401 });

    const { id } = await params;
    if (!documentIdSchema.safeParse(id).success) {
      return NextResponse.json({ error: 'Document non trouvé' }, { status: 404 });
    }

    const { data: document, error: documentError } = await supabaseAdmin
      .from('documents')
      .select('id, member_id, file_name, file_size, mime_type, file_url')
      .eq('id', id)
      .maybeSingle();

    if (documentError) throw documentError;
    if (!document) return NextResponse.json({ error: 'Document non trouvé' }, { status: 404 });
    if (document.member_id !== session.id && !canAccess(session.accessLevel, 'MASTER')) {
      return NextResponse.json({ error: 'Accès refusé' }, { status: 403 });
    }

    const fileId = getGoogleDriveFileId(document.file_url);
    if (!fileId || !/^[a-zA-Z0-9_-]+$/.test(fileId)) {
      return NextResponse.json({ error: 'Fichier indisponible' }, { status: 404 });
    }

    let fileStream: Awaited<ReturnType<typeof downloadFromGoogleDrive>>;
    try {
      fileStream = await downloadFromGoogleDrive(fileId);
    } catch (error) {
      console.error('Google Drive document download error:', error);
      return NextResponse.json({ error: 'Le fichier est temporairement indisponible.' }, { status: 502 });
    }

    const fileName = document.file_name || 'document';
    const fallbackFileName = fileName
      .replace(/[\\/"\r\n]/g, '_')
      .replace(/[^\x20-\x7e]/g, '_') || 'document';
    const encodedFileName = encodeURIComponent(fileName).replace(/[!'()*]/g, (character) =>
      `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
    );

    return new NextResponse(Readable.toWeb(fileStream) as ReadableStream<Uint8Array>, {
      headers: {
        'Cache-Control': 'private, no-store',
        'Content-Disposition': `attachment; filename="${fallbackFileName}"; filename*=UTF-8''${encodedFileName}`,
        'Content-Type': document.mime_type || 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    console.error('Document download error:', error);
    return NextResponse.json({ error: 'Impossible de télécharger le document.' }, { status: 500 });
  }
}
