import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin, createServerClient } from '@/lib/db';
import { getSession } from '@/lib/auth';
import { z } from 'zod';
import { checkRateLimit, getClientIp } from '@/lib/rate-limit';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Format email invalide'),
  password: z.string().min(1, 'Mot de passe requis')
});
const registerSchema = z.object({
  email: z.string().trim().toLowerCase().email('Format email invalide'),
  password: z.string().min(8, 'Le mot de passe doit contenir au moins 8 caractères'),
  matricule: z.string().optional(),
  firstName: z.string().trim().min(1, 'Prénom requis').max(80),
  lastName: z.string().trim().min(1, 'Nom requis').max(80),
  phone: z.string().trim().min(8, 'Numéro de téléphone requis').max(30).refine((value) => value.replace(/\D/g, '').length >= 8, 'Numéro de téléphone invalide'),
  institution: z.string().optional(),
  filiere: z.string().optional(),
  niveau: z.string().optional(),
  dateOfBirth: z.string().optional(),
  invitationCode: z.string().optional(),
});
const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Mot de passe actuel requis'),
  newPassword: z.string().min(8, 'Le nouveau mot de passe doit contenir au moins 8 caractères'),
  confirmPassword: z.string().min(1, 'Confirmation requise'),
}).refine((d) => d.newPassword === d.confirmPassword, { message: 'Les mots de passe ne correspondent pas', path: ['confirmPassword'] });

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const action = body.action;

    const limits: Record<string, { limit: number; windowMs: number }> = {
      login: { limit: 40, windowMs: 15 * 60 * 1000 },
      register: { limit: 20, windowMs: 60 * 60 * 1000 },
    };
    const policy = limits[action];
    if (policy && !await checkRateLimit(`auth:${action}:ip:${getClientIp(req.headers)}`, policy.limit, policy.windowMs)) {
      return NextResponse.json({ error: 'Trop de tentatives. Réessayez dans un moment.' }, { status: 429 });
    }

    const supabase = await createServerClient();

    if (action === 'login') {
      const parsed = loginSchema.safeParse(body);
      if (!parsed.success) {
        return NextResponse.json({ error: parsed.error.issues[0]?.message }, { status: 400 });
      }

      if (!await checkRateLimit(`auth:login:email:${parsed.data.email.trim().toLowerCase()}`, 10, 15 * 60 * 1000)) {
        return NextResponse.json({ error: 'Trop de tentatives. Réessayez dans un moment.' }, { status: 429 });
      }

      // Login using Supabase Auth
      const { data, error } = await supabase.auth.signInWithPassword({
        email: parsed.data.email,
        password: parsed.data.password,
      });

      if (error || !data.user) {
        if (error?.code === 'email_not_confirmed') {
          return NextResponse.json({ error: 'Confirmez votre adresse email avec le lien reçu avant de vous connecter.' }, { status: 403 });
        }
        return NextResponse.json({ error: 'Email ou mot de passe incorrect' }, { status: 401 });
      }

      // Check if account is active in members table
      const { data: member, error: memberError } = await supabaseAdmin
        .from('members')
        .select('id, matricule, first_name, last_name, email, phone, access_level, status, institution, filiere, niveau, photo_url')
        .eq('id', data.user.id)
        .single();

      if (memberError || !member) {
        await supabase.auth.signOut();
        return NextResponse.json({ error: 'Profil membre introuvable' }, { status: 404 });
      }

      if (member.status !== 'ACTIVE') {
        await supabase.auth.signOut();
        if (member.status === 'PENDING_VALIDATION') {
          return NextResponse.json({ error: 'Votre compte est en attente de validation par le super administrateur.' }, { status: 403 });
        }
        return NextResponse.json({ error: "Ce compte n'est pas actif." }, { status: 403 });
      }

      // Update last login
      await supabaseAdmin.from('members').update({ last_login_at: new Date().toISOString() }).eq('id', member.id);
      
      await supabaseAdmin.from('audit_logs').insert({
        action: 'LOGIN', actor_id: member.id, entity_type: 'Member', entity_id: member.id, details: '{"message": "Connexion réussie"}'
      });

      // Keep the login response aligned with the client session shape. Without
      // this mapping the initial store receives `access_level` instead of
      // `accessLevel`, so role-protected navigation only appears after reload.
      const sessionMember = {
        id: member.id,
        matricule: member.matricule,
        firstName: member.first_name,
        lastName: member.last_name,
        email: member.email,
        phone: member.phone,
        accessLevel: member.access_level,
        status: member.status,
        institution: member.institution,
        filiere: member.filiere,
        niveau: member.niveau,
        photoUrl: member.photo_url,
      };

      return NextResponse.json({ success: true, member: sessionMember });
    }

    if (action === 'register') {
      const parsed = registerSchema.safeParse(body);
      if (!parsed.success) {
        return NextResponse.json({ error: parsed.error.issues[0]?.message }, { status: 400 });
      }

      const matriculeToUse = parsed.data.matricule && parsed.data.matricule.trim() !== ''
        ? parsed.data.matricule.trim()
        : `FEUA-${Math.floor(100000 + Math.random() * 900000)}`;

      // Check if matricule exists. Do not continue when the lookup itself fails.
      const { data: existingMatricule, error: matriculeLookupError } = await supabaseAdmin
        .from('members').select('id').eq('matricule', matriculeToUse).maybeSingle();
      if (matriculeLookupError) {
        console.error('Registration matricule lookup error:', matriculeLookupError);
        return NextResponse.json({ error: 'Impossible de vérifier le matricule. Réessayez dans un moment.' }, { status: 503 });
      }
      if (existingMatricule) {
        return NextResponse.json({ error: 'Ce matricule est déjà utilisé.' }, { status: 409 });
      }

      // Create user in Auth
      const registrationAuth = createSupabaseClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
        { auth: { autoRefreshToken: false, persistSession: false } },
      );
      const { data: authData, error: authError } = await registrationAuth.auth.signUp({
        email: parsed.data.email,
        password: parsed.data.password,
        options: {
          emailRedirectTo: new URL('/login?verified=1', req.nextUrl.origin).toString(),
          data: {
            firstName: parsed.data.firstName,
            lastName: parsed.data.lastName,
            matricule: matriculeToUse,
          },
        },
      });

      if (authError || !authData.user) {
        if (authError?.message.toLowerCase().includes('already registered')) {
          return NextResponse.json({ error: 'Cet email est déjà enregistré.' }, { status: 409 });
        }
        if (authError?.message.toLowerCase().includes('matricule')) {
          return NextResponse.json({ error: 'Ce matricule vient d’être utilisé par un autre compte. Vérifiez-le puis réessayez.' }, { status: 409 });
        }
        console.error('Registration Auth error:', authError);
        return NextResponse.json({ error: "Impossible d'envoyer le lien de vérification. Vérifiez la configuration email de Supabase puis réessayez." }, { status: 503 });
      }

      if (authData.user.identities?.length === 0) {
        return NextResponse.json({ error: 'Cet email est déjà enregistré.' }, { status: 409 });
      }

      // Email confirmation must be enabled in Supabase Auth. Fail closed if
      // the project is configured to auto-confirm email addresses.
      if (authData.session) {
        const { error: cleanupError } = await supabaseAdmin.auth.admin.deleteUser(authData.user.id);
        if (cleanupError) console.error('Registration cleanup after unexpected session failed:', cleanupError);
        return NextResponse.json({
          error: "La vérification par email n'est pas activée dans Supabase. Activez la confirmation des emails puis réessayez.",
        }, { status: 503 });
      }

      const validDob = parsed.data.dateOfBirth && !isNaN(Date.parse(parsed.data.dateOfBirth))
        ? new Date(parsed.data.dateOfBirth).toISOString()
        : null;

      // Update the member profile (trigger already created it hopefully, but we update to be sure)
      const { error: updateError } = await supabaseAdmin.from('members').upsert({
        id: authData.user.id,
        email: parsed.data.email,
        matricule: matriculeToUse,
        first_name: parsed.data.firstName,
        last_name: parsed.data.lastName,
        phone: parsed.data.phone || null,
        institution: parsed.data.institution || 'INSTI Lokossa',
        filiere: parsed.data.filiere || 'Informatique',
        niveau: parsed.data.niveau || 'Licence 1',
        date_of_birth: validDob,
        access_level: 'MIN',
        status: 'PENDING_VALIDATION',
        country: 'Benin',
      });

      if (updateError) {
        console.error('Registration DB Error:', updateError);
        const { error: cleanupError } = await supabaseAdmin.auth.admin.deleteUser(authData.user.id);
        if (cleanupError) {
          console.error('Registration rollback failed:', cleanupError);
          return NextResponse.json({ error: 'Le profil n’a pas pu être enregistré. La création du compte doit être vérifiée par le support avant une nouvelle tentative.' }, { status: 500 });
        }
        if (updateError.code === '23505' && updateError.message.toLowerCase().includes('matricule')) {
          return NextResponse.json({ error: 'Ce matricule vient d’être utilisé par un autre compte. Vérifiez-le puis réessayez.' }, { status: 409 });
        }
        return NextResponse.json({ error: 'L’inscription n’a pas pu être enregistrée. Réessayez dans quelques minutes.' }, { status: 503 });
      }

      const { error: auditError } = await supabaseAdmin.from('audit_logs').insert({
        action: 'CREATE', actor_id: authData.user.id, entity_type: 'Member', entity_id: authData.user.id, details: '{"message": "Inscription membre"}'
      });
      if (auditError) console.error('Registration audit log error:', auditError);

      return NextResponse.json({
        success: true,
        message: 'Inscription enregistrée. Consultez votre boîte email et confirmez votre adresse avant de vous connecter. Votre compte sera ensuite soumis à la validation du CEO.'
      }, { status: 201 });
    }

    if (action === 'logout') {
      const session = await getSession();
      if (session) {
        await supabaseAdmin.from('audit_logs').insert({
          action: 'LOGOUT', actor_id: session.id, entity_type: 'Member', entity_id: session.id, details: '{"message": "Déconnexion"}'
        });
      }
      await supabase.auth.signOut();
      return NextResponse.json({ success: true });
    }

    if (action === 'changePassword') {
      const session = await getSession();
      if (!session) return NextResponse.json({ error: 'Non authentifié' }, { status: 401 });

      const parsed = changePasswordSchema.safeParse(body);
      if (!parsed.success) {
        return NextResponse.json({ error: parsed.error.issues[0]?.message }, { status: 400 });
      }

      const { data: { user } } = await supabase.auth.getUser();
      if (!user?.email) return NextResponse.json({ error: 'Session invalide' }, { status: 401 });
      const { error: currentPasswordError } = await supabase.auth.signInWithPassword({
        email: user.email,
        password: parsed.data.currentPassword,
      });
      if (currentPasswordError) return NextResponse.json({ error: 'Mot de passe actuel incorrect' }, { status: 400 });

      const { error } = await supabase.auth.updateUser({
        password: parsed.data.newPassword
      });

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }

      await supabaseAdmin.from('audit_logs').insert({
        action: 'UPDATE', actor_id: session.id, entity_type: 'Member', entity_id: session.id, details: '{"message": "Changement de mot de passe"}'
      });

      return NextResponse.json({ success: true, message: 'Mot de passe modifié avec succès.' });
    }

    return NextResponse.json({ error: 'Action non reconnue' }, { status: 400 });
  } catch (error) {
    console.error('Auth error:', error);
    return NextResponse.json({ error: 'Erreur serveur' }, { status: 500 });
  }
}

export async function GET() {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: 'Non authentifié' }, { status: 401 });
    return NextResponse.json({ member: session });
  } catch {
    return NextResponse.json({ error: 'Non authentifié' }, { status: 401 });
  }
}
