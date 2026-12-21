// =====================================================================
//  Edge Function: create-user
//  Creates auth user + profile in the caller's tenant.
//  Welcome email is sent immediately via Resend (unless skipped / affiliate).
//
//  Security:
//   - Caller JWT verified (gateway + getUser)
//   - admin  -> student | staff | instructor | admin | affiliate
//   - staff  -> student only
//   - New user inherits caller's institution_id only (tenant isolation)
//   - Service-role client never inherits the caller's Authorization header
// =====================================================================
import { createClient } from 'jsr:@supabase/supabase-js@2'
import { sendWelcomeResendEmail } from '../_shared/welcome-email.ts'
import {
  ENTITLEMENT_EMAIL_SUPPORT,
  institutionHasEntitlement,
} from '../_shared/plan-entitlements.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const CREATABLE_ROLES = ['student', 'staff', 'instructor', 'admin', 'affiliate', 'finance', 'registrar'] as const

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json' },
  })
}

function bearerToken(authHeader: string): string | null {
  const m = authHeader.match(/^Bearer\s+(.+)$/i)
  return m ? m[1].trim() : null
}

/** Normalize Edge secret (trim / strip accidental Bearer prefix). */
function normalizeSecret(raw: string | undefined | null): string {
  let key = String(raw || '').trim()
  if (/^bearer\s+/i.test(key)) key = key.replace(/^bearer\s+/i, '').trim()
  // Strip wrapping quotes if pasted into secrets UI
  if (
    (key.startsWith('"') && key.endsWith('"')) ||
    (key.startsWith("'") && key.endsWith("'"))
  ) {
    key = key.slice(1, -1).trim()
  }
  return key
}

const MIN_STUDENT_ID_LENGTH = 3

function studentIdAuthPassword(studentCode: string) {
  return String(studentCode || '').trim()
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })

  try {
    const url = Deno.env.get('SUPABASE_URL')
    const anonKey = normalizeSecret(Deno.env.get('SUPABASE_ANON_KEY'))
    const serviceKey = normalizeSecret(Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'))

    if (!url || !anonKey || !serviceKey) {
      return json({ error: 'Server misconfigured: missing Supabase secrets' }, 500)
    }

    const authHeader = req.headers.get('Authorization') ?? ''
    const token = bearerToken(authHeader)
    if (!token) return json({ error: 'Unauthorized: missing Bearer token' }, 401)

    // Caller verification ONLY
    const asCaller = createClient(url, anonKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { autoRefreshToken: false, persistSession: false },
    })

    const {
      data: { user },
      error: uErr,
    } = await asCaller.auth.getUser(token)

    if (uErr || !user) {
      return json(
        { error: `Unauthorized: ${uErr?.message || 'invalid or expired session'}` },
        401,
      )
    }

    // Same pattern as delete-user (proven working): clean service-role client,
    // do NOT copy the caller's Authorization header.
    const admin = createClient(url, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    })

    const { data: caller, error: callerErr } = await admin
      .from('profiles')
      .select('role, institution_id')
      .eq('id', user.id)
      .single()

    if (callerErr || !caller) return json({ error: 'No profile for caller' }, 403)
    if (!caller.institution_id) {
      return json({ error: 'Caller has no institution (tenant) assigned' }, 403)
    }

    const { data: callerInst } = await admin
      .from('institutions')
      .select('id, status')
      .eq('id', caller.institution_id)
      .maybeSingle()

    if (!callerInst || callerInst.status === 'suspended') {
      return json({ error: 'AUTH.TENANT_SUSPENDED' }, 403)
    }

    const body = await req.json()
    const email = String(body.email || '').trim().toLowerCase()
    const full_name = String(body.full_name || '').trim()
    const role = String(body.role || '').trim().toLowerCase()
    const phone = body.phone ? String(body.phone).trim() : null
    const university = body.university ? String(body.university).trim() : null
    const faculty = body.faculty ? String(body.faculty).trim() : null
    const year_of_study = body.year_of_study
      ? String(body.year_of_study).trim()
      : body.year
        ? String(body.year).trim()
        : null
    const affiliate_id_raw = body.affiliate_id ? String(body.affiliate_id).trim() : ''
    const affiliate_id =
      affiliate_id_raw && affiliate_id_raw !== 'none' ? affiliate_id_raw : null
    const requestedStudentCode = body.student_code
      ? String(body.student_code).trim().toUpperCase()
      : ''
    const password = body.password
    const planAllowsEmail = await institutionHasEntitlement(
      admin,
      caller.institution_id,
      ENTITLEMENT_EMAIL_SUPPORT,
    )
    // Starter ($39) has no email_support — skip welcome (matches plan card).
    const skipWelcomeEmail =
      body.skipWelcomeEmail === true ||
      role === 'affiliate' ||
      !planAllowsEmail
    const settlement_model =
      role === 'instructor' && String(body.settlement_model || '').trim() === 'fixed_fee'
        ? 'fixed_fee'
        : 'commission'
    const fixed_fee_amount =
      role === 'instructor' && settlement_model === 'fixed_fee'
        ? Math.max(0, Number(body.fixed_fee_amount) || 0)
        : 0
    let instructor_commission_rate: number | null = null
    if (role === 'instructor' && settlement_model === 'commission' && body.instructor_commission_rate != null && body.instructor_commission_rate !== '') {
      const n = Number(body.instructor_commission_rate)
      if (Number.isFinite(n)) {
        instructor_commission_rate = Math.min(1, Math.max(0, n))
      }
    }

    if (!email || !full_name || !role) {
      return json({ error: 'email, full_name, role are required' }, 400)
    }
    if (role === 'student' && !phone) {
      return json({ error: 'PHONE_REQUIRED' }, 400)
    }
    if (role === 'student' && requestedStudentCode) {
      if (requestedStudentCode.length < MIN_STUDENT_ID_LENGTH) {
        return json({ error: 'STUDENT_ID_TOO_SHORT' }, 400)
      }
      const { data: codeTaken } = await admin.rpc('student_code_is_taken', {
        p_institution_id: caller.institution_id,
        p_code: requestedStudentCode,
      })
      if (codeTaken) {
        return json({ error: 'STUDENT_ID_EXISTS' }, 409)
      }
    }
    if (role === 'instructor' && settlement_model === 'fixed_fee' && fixed_fee_amount <= 0) {
      return json({ error: 'fixed_fee_amount must be greater than 0 for fixed-fee instructors' }, 400)
    }
    if (!CREATABLE_ROLES.includes(role as (typeof CREATABLE_ROLES)[number])) {
      return json({ error: 'Invalid role. Use student | staff | instructor | admin | affiliate | finance | registrar' }, 400)
    }
    // Platform role is never creatable via tenant user management
    if (role === 'super_admin' || caller.role === 'super_admin') {
      return json({ error: 'Not allowed to create this role' }, 403)
    }

    // Permission Matrix — staff may create students only; instructors are admin-only
    const allowed =
      caller.role === 'admin' ||
      (caller.role === 'staff' && role === 'student')
    if (!allowed) {
      return json(
        {
          error:
            caller.role === 'staff'
              ? 'Staff may only create student accounts'
              : 'Not allowed to create this role',
        },
        403,
      )
    }

    const pwd =
      role === 'student' || !(password && String(password).length >= 6)
        ? crypto.randomUUID().slice(0, 8) + 'Aa1!'
        : String(password)

    // Same-tenant suspended user → reactivate (admin only) instead of failing
    const { data: existingProfile } = await admin
      .from('profiles')
      .select('id, role, status, institution_id')
      .eq('email', email)
      .maybeSingle()

    if (
      existingProfile &&
      existingProfile.institution_id === caller.institution_id &&
      existingProfile.status === 'suspended' &&
      caller.role === 'admin'
    ) {
      const { error: pwErr } = await admin.auth.admin.updateUserById(existingProfile.id, {
        password: pwd,
        email_confirm: true,
        user_metadata: { full_name, role },
      })
      if (pwErr) return json({ error: pwErr.message }, 400)

      const { error: reactivateErr } = await admin
        .from('profiles')
        .update({
          status: 'approved',
          full_name,
          role,
          phone,
          ...(role === 'student' && university ? { university } : {}),
          ...(role === 'student' && faculty ? { faculty } : {}),
          ...(role === 'student' && year_of_study ? { year_of_study } : {}),
          ...(role === 'student' && affiliate_id ? { affiliate_id } : {}),
          ...(role === 'instructor'
            ? { settlement_model, fixed_fee_amount, instructor_commission_rate }
            : {}),
        })
        .eq('id', existingProfile.id)

      if (reactivateErr) return json({ error: reactivateErr.message }, 400)

      const { data: inst } = await admin
        .from('institutions')
        .select('name, email, subdomain')
        .eq('id', caller.institution_id)
        .single()

      const institutionName = inst?.name ?? 'Training Center'
      let emailed = false
      let emailError: string | null = null
      if (!skipWelcomeEmail) {
        const sent = await sendWelcomeResendEmail({
          to: email,
          institutionName,
          fullName: full_name,
          role,
          loginEmail: email,
          temporaryPassword: pwd,
          companyEmail: inst?.email || null,
          subdomain: inst?.subdomain || null,
        })
        emailed = sent.ok
        if (!sent.ok) {
          emailError = sent.error
          console.error('[create-user] welcome email failed (reactivate)', sent.error)
        }
      } else if (!planAllowsEmail && role !== 'affiliate' && body.skipWelcomeEmail !== true) {
        emailError = 'PLAN_ENTITLEMENT_REQUIRED: email_support'
      }

      return json(
        {
          id: existingProfile.id,
          email,
          password: pwd,
          role,
          full_name,
          institution_id: caller.institution_id,
          institution_name: institutionName,
          institution_subdomain: inst?.subdomain || null,
          reactivated: true,
          emailed,
          email_skipped: skipWelcomeEmail,
          email_error: emailError,
        },
        200,
      )
    }

    const { data: created, error: cErr } = await admin.auth.admin.createUser({
      email,
      password: pwd,
      email_confirm: true,
      user_metadata: { full_name, role },
    })

    if (cErr || !created?.user) {
      const msg = cErr?.message ?? 'createUser failed'
      const lower = msg.toLowerCase()
      console.error('[create-user] admin.createUser failed', msg)

      if (
        lower.includes('already been registered') ||
        lower.includes('already registered') ||
        lower.includes('already exists') ||
        lower.includes('email_exists') ||
        lower.includes('duplicate')
      ) {
        return json(
          { error: 'USER_ACCOUNT_EXISTS: A user with this email already exists' },
          409,
        )
      }

      return json({ error: msg }, 400)
    }

    const newUserId = created.user.id

    const { error: pErr } = await admin.from('profiles').insert({
      id: newUserId,
      institution_id: caller.institution_id,
      role,
      status: 'approved',
      full_name,
      email,
      phone,
      ...(role === 'student' && requestedStudentCode ? { student_code: requestedStudentCode } : {}),
      ...(role === 'student' && university ? { university } : {}),
      ...(role === 'student' && faculty ? { faculty } : {}),
      ...(role === 'student' && year_of_study ? { year_of_study } : {}),
      ...(role === 'student' && affiliate_id ? { affiliate_id } : {}),
      settlement_model: role === 'instructor' ? settlement_model : 'commission',
      fixed_fee_amount: role === 'instructor' ? fixed_fee_amount : 0,
      instructor_commission_rate: role === 'instructor' ? instructor_commission_rate : null,
    })

    if (pErr) {
      await admin.auth.admin.deleteUser(newUserId)
      console.error('[create-user] profile insert failed', pErr.message)
      const dup =
        pErr.code === '23505' &&
        /student_code|student_serial/i.test(`${pErr.message} ${pErr.details || ''}`)
      return json({ error: dup ? 'STUDENT_ID_EXISTS' : pErr.message }, dup ? 409 : 400)
    }

    const { data: createdProfile } = await admin
      .from('profiles')
      .select('student_code')
      .eq('id', newUserId)
      .maybeSingle()

    let returnedPassword = pwd
    if (role === 'student') {
      const studentCode = String(createdProfile?.student_code || '').trim()
      if (!studentCode) {
        await admin.auth.admin.deleteUser(newUserId)
        return json({ error: 'STUDENT_ID_REQUIRED' }, 400)
      }
      const loginPassword = studentIdAuthPassword(studentCode)
      if (loginPassword.length < MIN_STUDENT_ID_LENGTH) {
        await admin.auth.admin.deleteUser(newUserId)
        return json({ error: 'STUDENT_ID_TOO_SHORT' }, 400)
      }
      const { error: pwErr } = await admin.rpc('set_auth_password_exact', {
        p_user_id: newUserId,
        p_password: loginPassword,
      })
      if (pwErr) {
        await admin.auth.admin.deleteUser(newUserId)
        console.error('[create-user] student ID password failed', pwErr.message)
        const short = /student_id_too_short|at least \d+ characters/i.test(pwErr.message || '')
        return json({ error: short ? 'STUDENT_ID_TOO_SHORT' : 'STUDENT_PASSWORD_FAILED' }, 400)
      }
      returnedPassword = loginPassword
    }

    const { data: inst } = await admin
      .from('institutions')
      .select('name, email, subdomain')
      .eq('id', caller.institution_id)
      .single()

    const institutionName = inst?.name ?? 'Training Center'
    let emailed = false
    let emailError: string | null = null
    if (!skipWelcomeEmail) {
      const sent = await sendWelcomeResendEmail({
        to: email,
        institutionName,
        fullName: full_name,
        role,
        loginEmail: email,
        temporaryPassword: returnedPassword,
        companyEmail: inst?.email || null,
        subdomain: inst?.subdomain || null,
      })
      emailed = sent.ok
      if (!sent.ok) {
        emailError = sent.error
        console.error('[create-user] welcome email failed', sent.error)
      }
    } else if (!planAllowsEmail && role !== 'affiliate' && body.skipWelcomeEmail !== true) {
      emailError = 'PLAN_ENTITLEMENT_REQUIRED: email_support'
    }

    return json(
      {
        id: newUserId,
        email,
        password: returnedPassword,
        role,
        full_name,
        student_code: createdProfile?.student_code || null,
        institution_id: caller.institution_id,
        institution_name: institutionName,
        institution_subdomain: inst?.subdomain || null,
        emailed,
        email_skipped: skipWelcomeEmail,
        email_error: emailError,
      },
      200,
    )
  } catch (e) {
    console.error('[create-user] unhandled', e)
    return json({ error: String(e) }, 500)
  }
})
