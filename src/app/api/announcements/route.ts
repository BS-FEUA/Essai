import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/db';
import { getSession, canAccess } from '@/lib/auth';
import { z } from 'zod';

const createAnnouncementSchema = z.object({
  title: z.string().trim().min(1).max(200),
  content: z.string().trim().min(1).max(10_000),
  isUrgent: z.boolean().optional().default(false),
});

const updateAnnouncementSchema = z.object({
  id: z.string().uuid(),
  title: z.string().trim().min(1).max(200).optional(),
  content: z.string().trim().min(1).max(10_000).optional(),
  isUrgent: z.boolean().optional(),
  isActive: z.boolean().optional(),
}).refine(({ title, content, isUrgent, isActive }) =>
  title !== undefined || content !== undefined || isUrgent !== undefined || isActive !== undefined,
);

export async function GET() {
  try {
    const { data: announcementsRaw, error } = await supabaseAdmin
      .from('announcements')
      .select('id, title, content, is_urgent, is_active, created_by, created_at, updated_at')
      .eq('is_active', true)
      .order('is_urgent', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(20);

    if (error) throw error;

    const announcements = (announcementsRaw || []).map(a => ({
      ...a,
      isUrgent: a.is_urgent,
      isActive: a.is_active,
      createdBy: a.created_by,
      createdAt: a.created_at,
      updatedAt: a.updated_at,
    }));

    return NextResponse.json({ announcements });
  } catch (error) {
    console.error('Announcements GET error:', error);
    return NextResponse.json({ error: 'Erreur serveur' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: 'Non authentifié' }, { status: 401 });
    if (!canAccess(session.accessLevel, 'MAST')) return NextResponse.json({ error: 'Accès refusé' }, { status: 403 });

    let body: unknown;
    try { body = await req.json(); } catch { return NextResponse.json({ error: 'Corps JSON invalide' }, { status: 400 }); }
    const parsed = createAnnouncementSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: 'Annonce invalide' }, { status: 400 });
    const { title, content, isUrgent } = parsed.data;

    const { data: announcement, error } = await supabaseAdmin
      .from('announcements')
      .insert({ title, content, is_urgent: isUrgent, created_by: session.id })
      .select('id, title, content, is_urgent, is_active, created_by, created_at, updated_at')
      .single();

    if (error) throw error;

    return NextResponse.json({ success: true, announcement }, { status: 201 });
  } catch (error) {
    console.error('Announcements POST error:', error);
    return NextResponse.json({ error: 'Erreur serveur' }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: 'Non authentifié' }, { status: 401 });
    if (!canAccess(session.accessLevel, 'MAST')) return NextResponse.json({ error: 'Accès refusé' }, { status: 403 });

    let body: unknown;
    try { body = await req.json(); } catch { return NextResponse.json({ error: 'Corps JSON invalide' }, { status: 400 }); }
    const parsed = updateAnnouncementSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: 'Mise à jour invalide' }, { status: 400 });
    const { id, title, content, isUrgent, isActive } = parsed.data;

    const updateData = {
      ...(title !== undefined && { title }),
      ...(content !== undefined && { content }),
      ...(isUrgent !== undefined && { is_urgent: isUrgent }),
      ...(isActive !== undefined && { is_active: isActive }),
    };

    const { data: updated, error } = await supabaseAdmin
      .from('announcements')
      .update(updateData)
      .eq('id', id)
      .select('id, title, content, is_urgent, is_active, created_by, created_at, updated_at')
      .single();

    if (error) throw error;

    await supabaseAdmin.from('audit_logs').insert({
      action: 'UPDATE', actor_id: session.id, entity_type: 'Announcement', entity_id: id,
      details: JSON.stringify({ message: `Mise à jour annonce: ${updated.title}` }),
    });

    return NextResponse.json({ success: true, announcement: updated });
  } catch (error) {
    console.error('Announcements PUT error:', error);
    return NextResponse.json({ error: 'Erreur serveur' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: 'Non authentifié' }, { status: 401 });
    if (!canAccess(session.accessLevel, 'MAST')) return NextResponse.json({ error: 'Accès refusé' }, { status: 403 });

    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');
    if (!id) return NextResponse.json({ error: 'ID requis' }, { status: 400 });

    const { data: ann, error: announcementError } = await supabaseAdmin.from('announcements')
      .select('id, title').eq('id', id).maybeSingle();
    if (announcementError) throw announcementError;
    if (!ann) return NextResponse.json({ error: 'Annonce introuvable' }, { status: 404 });

    const { error } = await supabaseAdmin.from('announcements').delete().eq('id', id);
    if (error) throw error;

    await supabaseAdmin.from('audit_logs').insert({
      action: 'DELETE', actor_id: session.id, entity_type: 'Announcement', entity_id: id,
      details: JSON.stringify({ message: `Suppression annonce: ${ann.title}` }),
    });

    return NextResponse.json({ success: true, message: 'Annonce supprimée avec succès' });
  } catch (error) {
    console.error('Announcements DELETE error:', error);
    return NextResponse.json({ error: 'Erreur serveur' }, { status: 500 });
  }
}
