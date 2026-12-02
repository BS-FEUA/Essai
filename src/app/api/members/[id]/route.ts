import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/db';
import { getSession, canAccess } from '@/lib/auth';

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: 'Non authentifié' }, { status: 401 });
    const { id } = await params;

    if (session.id !== id && !canAccess(session.accessLevel, 'MASTER')) {
      return NextResponse.json({ error: 'Accès refusé' }, { status: 403 });
    }

    const { data: memberRaw, error: memberError } = await supabaseAdmin
      .from('members')
      .select('id, matricule, first_name, last_name, email, phone, access_level, status, institution, filiere, niveau, photo_url, fiche_soumise, carte_etudiant, date_of_birth, created_at, updated_at, last_login_at')
      .eq('id', id)
      .single();

    if (memberError || !memberRaw) return NextResponse.json({ error: 'Membre non trouvé' }, { status: 404 });

    // Fetch related data in parallel
    const relatedResults = await Promise.all([
      supabaseAdmin.from('documents').select('id, title, type, file_name, file_size, mime_type, file_url, member_id, created_at').eq('member_id', id).order('created_at', { ascending: false }).limit(10),
      supabaseAdmin.from('cash_transactions').select('id, register_id, member_id, type, amount, description, status, created_at, register:cash_registers(id, name)').eq('member_id', id).order('created_at', { ascending: false }).limit(10),
      supabaseAdmin.from('uniform_orders').select('id, member_id, taille, quantity, status, total_amount, created_at').eq('member_id', id).order('created_at', { ascending: false }).limit(10),
      session.id === id
        ? supabaseAdmin.from('notifications').select('id, member_id, title, content, status, created_at, link').eq('member_id', session.id).order('created_at', { ascending: false }).limit(5)
        : Promise.resolve({ data: [], error: null }),
    ]);
    const relatedError = relatedResults.find((result) => result.error)?.error;
    if (relatedError) throw relatedError;
    const [documentsResult, cashResult, ordersResult, notificationsResult] = relatedResults;
    const documents = documentsResult.data;
    const cashTransactions = cashResult.data;
    const uniformOrders = ordersResult.data;
    const notifications = notificationsResult.data;

    const canViewFinancialDetails = canAccess(session.accessLevel, 'MAST_IN');

    const member = {
      ...memberRaw,
      firstName: memberRaw.first_name,
      lastName: memberRaw.last_name,
      accessLevel: memberRaw.access_level,
      photoUrl: memberRaw.photo_url,
      ficheSoumise: memberRaw.fiche_soumise,
      carteEtudiant: memberRaw.carte_etudiant,
      lastLoginAt: memberRaw.last_login_at,
      dateOfBirth: memberRaw.date_of_birth,
      createdAt: memberRaw.created_at,
      updatedAt: memberRaw.updated_at,
      documents: (documents || []).map(d => ({ ...d, fileName: d.file_name, fileSize: d.file_size, mimeType: d.mime_type, fileUrl: d.file_url, memberId: d.member_id })),
      cashTransactions: canViewFinancialDetails
        ? (cashTransactions || []).map(t => ({ ...t, registerId: t.register_id, memberId: t.member_id }))
        : [],
      uniformOrders: (uniformOrders || []).map(o => ({ ...o, memberId: o.member_id, totalAmount: o.total_amount })),
      notifications: (notifications || []).map(n => ({ ...n, memberId: n.member_id })),
    };

    return NextResponse.json({ member });
  } catch (error) {
    console.error('Member GET error:', error);
    return NextResponse.json({ error: 'Erreur serveur' }, { status: 500 });
  }
}
