import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/db';
import { getSession, canAccess } from '@/lib/auth';
import { z } from 'zod';
import { getPagination } from '@/lib/pagination';
import { checkRateLimit } from '@/lib/rate-limit';
import { randomUUID } from 'node:crypto';

const MAX_PROOF_BYTES = 4 * 1024 * 1024;
const PROOF_MIME_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const orderSchema = z.object({
  idempotencyKey: z.string().uuid(),
  taille: z.enum(['XS', 'S', 'M', 'L', 'XL', 'XXL']),
  quantity: z.number().int().min(1).max(10),
  notes: z.string().trim().max(1000).optional(),
  paymentMethod: z.enum(['ESPECES', 'MOBILE_MONEY', 'VIREMENT', 'POSTE']).default('ESPECES'),
  paymentRef: z.string().trim().max(100).optional(),
});
const orderStatusSchema = z.enum(['VAL1', 'VAL2', 'LIVRE', 'ANNULE']);

function matchesProofMime(buffer: Buffer, mimeType: string) {
  switch (mimeType) {
    case 'image/jpeg':
      return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    case 'image/png':
      return buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case 'image/webp':
      return buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP';
    default:
      return false;
  }
}

export async function GET(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: 'Non authentifié' }, { status: 401 });

    const { searchParams } = new URL(req.url);
    const status = searchParams.get('status') || '';
    const { page, limit, from, to } = getPagination(searchParams, 20);

    let query = supabaseAdmin
      .from('uniform_orders')
      .select(`
        id, member_id, taille, quantity, status, total_amount, payment_method, payment_ref, payment_proof_path,
        validated1_by, validated1_at, validated2_by, validated2_at, livred_at, notes, created_at, updated_at,
        member:members!uniform_orders_member_id_fkey(id, first_name, last_name, matricule, phone),
        validator1:members!uniform_orders_validated1_by_fkey(id, first_name, last_name),
        validator2:members!uniform_orders_validated2_by_fkey(id, first_name, last_name)
      `, { count: 'exact' });

    if (status) query = query.eq('status', status);

    // MIN/MIX only see their own orders
    if (!canAccess(session.accessLevel, 'MASTER')) {
      query = query.eq('member_id', session.id);
    }

    query = query.order('created_at', { ascending: false }).range(from, to);

    const { data: ordersRaw, count, error } = await query;

    if (error) throw error;

    const orders = await Promise.all((ordersRaw || []).map(async (o: any) => {
      const { payment_proof_path: proofPath, ...orderFields } = o;
      let paymentProofUrl: string | null = null;
      if (proofPath) {
        const { data } = await supabaseAdmin.storage
          .from('uniform-payment-proofs')
          .createSignedUrl(proofPath, 10 * 60);
        paymentProofUrl = data?.signedUrl || null;
      }
      return {
        ...orderFields,
        memberId: o.member_id,
        totalAmount: o.total_amount,
        paymentMethod: o.payment_method,
        paymentRef: o.payment_ref,
        paymentProofUrl,
        validated1By: o.validated1_by,
        validated1At: o.validated1_at,
        validated2By: o.validated2_by,
        validated2At: o.validated2_at,
        livredAt: o.livred_at,
        createdAt: o.created_at,
        updatedAt: o.updated_at,
        member: o.member ? {
          id: Array.isArray(o.member) ? o.member[0].id : o.member.id,
          firstName: Array.isArray(o.member) ? o.member[0].first_name : o.member.first_name,
          lastName: Array.isArray(o.member) ? o.member[0].last_name : o.member.last_name,
          matricule: Array.isArray(o.member) ? o.member[0].matricule : o.member.matricule,
          phone: Array.isArray(o.member) ? o.member[0].phone : o.member.phone,
        } : null,
        validator1: o.validator1 ? {
          id: Array.isArray(o.validator1) ? o.validator1[0].id : o.validator1.id,
          firstName: Array.isArray(o.validator1) ? o.validator1[0].first_name : o.validator1.first_name,
          lastName: Array.isArray(o.validator1) ? o.validator1[0].last_name : o.validator1.last_name,
        } : null,
        validator2: o.validator2 ? {
          id: Array.isArray(o.validator2) ? o.validator2[0].id : o.validator2.id,
          firstName: Array.isArray(o.validator2) ? o.validator2[0].first_name : o.validator2.first_name,
          lastName: Array.isArray(o.validator2) ? o.validator2[0].last_name : o.validator2.last_name,
        } : null,
      };
    }));

    return NextResponse.json({ orders, total: count || 0, page, limit, pages: Math.ceil((count || 0) / limit) });
  } catch (error) {
    console.error('Uniforms GET error:', error);
    return NextResponse.json({ error: 'Erreur serveur' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: 'Non authentifié' }, { status: 401 });
    if (!await checkRateLimit(`uniform-order:${session.id}`, 5, 15 * 60 * 1000)) {
      return NextResponse.json({ error: 'Trop de commandes. Réessayez dans 15 minutes.' }, { status: 429 });
    }

    const contentType = req.headers.get('content-type') || '';
    let rawOrder: Record<string, unknown>;
    let proofFile: File | null = null;

    if (contentType.includes('multipart/form-data')) {
      const formData = await req.formData();
      rawOrder = {
        taille: formData.get('taille'),
        quantity: Number(formData.get('quantity')),
        notes: formData.get('notes') || undefined,
        paymentMethod: formData.get('paymentMethod') || undefined,
        idempotencyKey: formData.get('idempotencyKey'),
      };
      const file = formData.get('paymentProof');
      if (file instanceof File) proofFile = file;
    } else {
      rawOrder = await req.json();
    }

    const parsed = orderSchema.safeParse(rawOrder);
    if (!parsed.success) return NextResponse.json({ error: 'Commande invalide' }, { status: 400 });
    const { idempotencyKey, taille, quantity, notes, paymentMethod, paymentRef } = parsed.data;
    if (paymentMethod === 'POSTE' && !proofFile) {
      return NextResponse.json({ error: 'Ajoutez une photo du reçu de paiement de La Poste.' }, { status: 400 });
    }
    if (proofFile && (!PROOF_MIME_EXTENSIONS[proofFile.type] || proofFile.size === 0 || proofFile.size > MAX_PROOF_BYTES)) {
      return NextResponse.json({ error: 'La preuve doit être une photo JPG, PNG ou WebP de 4 Mo maximum.' }, { status: 400 });
    }
    const proofBuffer = proofFile ? Buffer.from(await proofFile.arrayBuffer()) : null;
    if (proofFile && proofBuffer && !matchesProofMime(proofBuffer, proofFile.type)) {
      return NextResponse.json({ error: 'Le contenu de la preuve ne correspond pas au format déclaré.' }, { status: 400 });
    }

    let proofPath: string | null = null;
    if (proofFile) {
      const extension = PROOF_MIME_EXTENSIONS[proofFile.type];
      proofPath = `${session.id}/${randomUUID()}.${extension}`;
      const { error: storageError } = await supabaseAdmin.storage
        .from('uniform-payment-proofs')
        .upload(proofPath, proofBuffer!, {
          contentType: proofFile.type,
          upsert: false,
        });
      if (storageError) {
        console.error('Uniform payment proof upload error:', storageError);
        if (storageError.message.toLowerCase().includes('bucket')) {
          return NextResponse.json({ error: 'Le stockage privé des reçus n’est pas encore configuré. Exécutez la migration Supabase 010.' }, { status: 503 });
        }
        return NextResponse.json({ error: 'Impossible d’enregistrer la photo du reçu.' }, { status: 500 });
      }
    }
    const unitPrice = 15000;

    const { data: createdOrders, error } = await supabaseAdmin.rpc('create_uniform_order', {
      p_member_id: session.id,
      p_taille: taille,
      p_quantity: quantity,
      p_total_amount: quantity * unitPrice,
      p_notes: notes ?? null,
      p_payment_method: paymentMethod,
      p_payment_ref: paymentRef ?? null,
      p_payment_proof_path: proofPath,
      p_idempotency_key: idempotencyKey,
    });

    if (error || !createdOrders?.[0]) {
      if (proofPath) await supabaseAdmin.storage.from('uniform-payment-proofs').remove([proofPath]);
      if (error?.message.includes('IDEMPOTENCY_KEY_REUSED')) {
        return NextResponse.json({ error: 'Cette clé correspond déjà à une commande différente.' }, { status: 409 });
      }
      throw error || new Error('La création de la commande n’a retourné aucun résultat.');
    }

    const order = createdOrders[0];
    if (proofPath && order.payment_proof_path !== proofPath) {
      await supabaseAdmin.storage.from('uniform-payment-proofs').remove([proofPath]);
    }
    const { idempotency_key: _idempotencyKey, payment_proof_path: _proofPath, ...safeOrder } = order;
    return NextResponse.json({ success: true, order: safeOrder });
  } catch (error) {
    console.error('Uniforms POST error:', error);
    return NextResponse.json({ error: 'Erreur serveur' }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: 'Non authentifié' }, { status: 401 });
    if (!canAccess(session.accessLevel, 'MASTER')) return NextResponse.json({ error: 'Accès refusé' }, { status: 403 });

    const body = await req.json();
    const { orderId, status: newStatus } = body;

    if (!z.string().uuid().safeParse(orderId).success || !orderStatusSchema.safeParse(newStatus).success) return NextResponse.json({ error: 'Validation invalide' }, { status: 400 });

    const { data: order, error: orderError } = await supabaseAdmin.from('uniform_orders')
      .select('id, status, validated1_by').eq('id', orderId).maybeSingle();
    if (orderError) throw orderError;
    if (!order) return NextResponse.json({ error: 'Commande non trouvée' }, { status: 404 });

    const expectedNextStatus: Record<string, string[]> = {
      EN_ATTENTE: ['VAL1', 'ANNULE'],
      VAL1: ['VAL2', 'ANNULE'],
      VAL2: ['LIVRE', 'ANNULE'],
    };
    if (!expectedNextStatus[order.status]?.includes(newStatus)) {
      return NextResponse.json({ error: 'Transition de statut invalide' }, { status: 409 });
    }
    if (newStatus === 'VAL2' && order.validated1_by === session.id) {
      return NextResponse.json({ error: 'Le second validateur doit être différent du premier' }, { status: 403 });
    }

    const updateData: any = { status: newStatus };

    // Double validation flow
    if (newStatus === 'VAL1') {
      updateData.validated1_by = session.id;
      updateData.validated1_at = new Date().toISOString();
    } else if (newStatus === 'VAL2') {
      updateData.validated2_by = session.id;
      updateData.validated2_at = new Date().toISOString();
    } else if (newStatus === 'LIVRE') {
      updateData.livred_at = new Date().toISOString();
    }

    const { data: updated, error } = await supabaseAdmin.from('uniform_orders')
      .update(updateData)
      .eq('id', orderId)
      .eq('status', order.status)
      .select('id, member_id, taille, quantity, status, total_amount, payment_method, payment_ref, validated1_by, validated1_at, validated2_by, validated2_at, livred_at, notes, created_at, updated_at')
      .maybeSingle();
    if (error) throw error;
    if (!updated) return NextResponse.json({ error: 'La commande a déjà été modifiée. Rechargez la liste avant de réessayer.' }, { status: 409 });
    
    return NextResponse.json({ success: true, order: updated });
  } catch (error) {
    console.error('Uniforms PUT error:', error);
    return NextResponse.json({ error: 'Erreur serveur' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: 'Non authentifié' }, { status: 401 });
    if (session.accessLevel !== 'CEO') return NextResponse.json({ error: 'Action réservée au CEO' }, { status: 403 });

    const { searchParams } = new URL(req.url);
    const orderId = searchParams.get('id');
    if (!orderId) return NextResponse.json({ error: 'ID requis' }, { status: 400 });

    const { data: order, error: orderError } = await supabaseAdmin.from('uniform_orders')
      .select('id').eq('id', orderId).maybeSingle();
    if (orderError) throw orderError;
    if (!order) return NextResponse.json({ error: 'Commande non trouvée' }, { status: 404 });

    const { error } = await supabaseAdmin.from('uniform_orders').delete().eq('id', orderId);
    if (error) throw error;
    
    await supabaseAdmin.from('audit_logs').insert({ action: 'UNIFORM_ORDER', actor_id: session.id, entity_type: 'UniformOrder', entity_id: orderId, details: JSON.stringify({ message: `Suppression CEO de la commande ${orderId}` }) });
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Uniforms DELETE error:', error);
    return NextResponse.json({ error: 'Erreur serveur' }, { status: 500 });
  }
}
