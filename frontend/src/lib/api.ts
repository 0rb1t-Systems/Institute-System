/**
 * Supabase-backed Phase 1–3 API (live DB + RLS).
 * Document-request workflow remains out of v1 scope and throws FEATURE_UNAVAILABLE.
 */
import { shrinkImage } from '@/lib/shrinkImage'
import { supabase, getSupabaseUrl } from '@/lib/supabaseClient'
import { resolvePublicTenantSubdomain, cacheTenantForHost, isLikelyCustomTenantHost } from '@/lib/institution'
import { createDefaultUploadFieldLayout } from '@/lib/certificateBuilder'
import { LANDING_TEMPLATE_IDS } from '@/lib/landingTemplates'
import { landingContentForSave } from '@/lib/landingContent'

const notReady = (_feature) => new Error('FEATURE_UNAVAILABLE')

/** Supabase caps a single response at ~1000 rows unless paginated. */
const SUPABASE_PAGE_SIZE = 1000

/**
 * Fetch every row for a table query (ordered), paging past the default 1000-row cap.
 * Without this, older exam_results / gradebook rows silently vanish from the UI.
 */
async function fetchAllPaged(buildQuery) {
  const all = []
  let from = 0
  for (;;) {
    const to = from + SUPABASE_PAGE_SIZE - 1
    const { data, error } = await buildQuery().range(from, to)
    if (error) throw error
    const chunk = data || []
    all.push(...chunk)
    if (chunk.length < SUPABASE_PAGE_SIZE) break
    from += SUPABASE_PAGE_SIZE
  }
  return all
}

const INST_SELECT =
  'id, name, subdomain, custom_domain, custom_domain_www, custom_domain_status, custom_domain_verification_token, custom_domain_verified_at, custom_domain_error, logo_url, description, email, phone, address, website, motto, theme_primary, theme_accent, theme_tertiary, social_whatsapp, social_facebook, social_tiktok, status, created_at, affiliate_commission_rate, registration_fee_amount, default_instructor_commission_rate, currency, currency_symbol, signatory_left_title, signatory_right_title, signatory_left_name, signatory_right_name, seal_url, signature_url, certificate_footer_text, transcript_footer_text, transcript_narrative_text, invoice_footer_text, certificate_number_start, certificate_number_pad, certificate_number_last, student_id_prefix, student_id_start, student_id_pad, student_id_last, settings_completed_at, landing_template_id, hero_image_url, hero_headline, footer_text, landing_content, grading_scale, dashboard_theme'

/** Short-lived profile cache — avoids N+1 profile round-trips in bulk flows. */
let _myProfileCache: { at: number; userId: string; row: any } | null = null
const MY_PROFILE_TTL_MS = 30_000

export function clearMyProfileCache() {
  _myProfileCache = null
}

async function requireUser() {
  const { data, error } = await supabase.auth.getUser()
  if (error || !data.user) throw new Error('UNAUTHORIZED')
  return data.user
}

async function getMyProfile() {
  const now = Date.now()
  // Prefer local session so a warm cache does not pay auth.getUser() latency.
  const { data: sessionData } = await supabase.auth.getSession()
  const sessionUserId = sessionData?.session?.user?.id
  if (
    sessionUserId &&
    _myProfileCache &&
    _myProfileCache.userId === sessionUserId &&
    now - _myProfileCache.at < MY_PROFILE_TTL_MS
  ) {
    return _myProfileCache.row
  }
  const user = await requireUser()
  if (
    _myProfileCache &&
    _myProfileCache.userId === user.id &&
    now - _myProfileCache.at < MY_PROFILE_TTL_MS
  ) {
    return _myProfileCache.row
  }
  const { data, error } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .single()
  if (error) throw error
  _myProfileCache = { at: now, userId: user.id, row: data }
  return data
}

function mapProfile(p) {
  if (!p) return null
  return {
    ...p,
    name: p.full_name,
    username: p.student_code || p.email?.split('@')[0] || p.id.slice(0, 8),
    student_code: p.student_code || p.email?.split('@')[0] || p.id.slice(0, 8),
    avatar_url: p.avatar_url ?? null,
  }
}

function mapStudent(p) {
  if (!p) return null
  return {
    id: p.id,
    profile_id: p.id,
    student_code: p.student_code || (p.email?.split('@')[0] || p.id.slice(0, 8)).toUpperCase(),
    name: p.full_name,
    email: p.email,
    phone: p.phone ?? null,
    university_name: p.university ?? p.university_name ?? null,
    university: p.university ?? p.university_name ?? null,
    faculty: p.faculty ?? null,
    year: p.year_of_study ?? p.year ?? null,
    year_of_study: p.year_of_study ?? p.year ?? null,
    address: '',
    registration_date: p.created_at,
    avatar_url: p.avatar_url ?? null,
    status: p.status,
    institution_id: p.institution_id,
    role: p.role,
    affiliate_id: p.affiliate_id ?? null,
  }
}

function mapClass(row) {
  if (!row) return null
  const durationMonths =
    typeof row.duration === 'number'
      ? row.duration
      : parseInt(String(row.duration || '1').replace(/\D/g, ''), 10) || 1
  const settlementModel =
    row.settlement_model === 'fixed_fee' ? 'fixed_fee' : 'commission'
  const instructorRow = row.instructor && typeof row.instructor === 'object' ? row.instructor : null
  const instructorName = String(
    instructorRow?.full_name || instructorRow?.name || row.instructor_name || '',
  ).trim()
  return {
    ...row,
    fee: Number(row.total_fee ?? 0),
    is_active: row.status === 'active',
    start_date: row.start_month,
    end_date: row.end_month,
    duration_months: durationMonths,
    commission_rate: Number(row.commission_rate ?? 0),
    settlement_model: settlementModel,
    instructor_fixed_fee: Number(row.instructor_fixed_fee ?? 0),
    instructor: instructorRow
      ? {
          id: instructorRow.id,
          name: instructorName || instructorRow.full_name || null,
          full_name: instructorRow.full_name || instructorName || null,
        }
      : instructorName
        ? { id: row.instructor_id, name: instructorName, full_name: instructorName }
        : null,
    instructorName: instructorName || null,
    is_pinned: Boolean(row.is_pinned),
  }
}

function classPayloadFromUi(data) {
  const settlementModel =
    data.settlement_model === 'fixed_fee' ? 'fixed_fee' : 'commission'
  const payload = {
    name: data.name,
    program_type: data.program_type || (data.diploma_id ? 'diploma' : 'course'),
    course_id: data.course_id && data.course_id !== 'none' ? data.course_id : null,
    diploma_id: data.diploma_id && data.diploma_id !== 'none' ? data.diploma_id : null,
    instructor_id: data.instructor_id && data.instructor_id !== 'none' ? data.instructor_id : null,
    start_month: data.start_date || data.start_month || null,
    end_month: data.end_date || data.end_month || null,
    duration:
      data.duration_months != null
        ? String(data.duration_months)
        : data.duration != null
          ? String(data.duration)
          : '1',
    total_fee: Number(data.fee ?? data.total_fee ?? 0),
    status:
      data.is_active === false || data.status === 'inactive' ? 'inactive' : 'active',
    commission_rate: Number(data.commission_rate ?? 0),
    settlement_model: settlementModel,
    instructor_fixed_fee:
      settlementModel === 'fixed_fee'
        ? Math.max(0, Number(data.instructor_fixed_fee ?? 0))
        : 0,
    transcript_narrative_text:
      data.transcript_narrative_text === undefined
        ? undefined
        : String(data.transcript_narrative_text || '').trim() || null,
  }
  if (payload.transcript_narrative_text === undefined) {
    delete payload.transcript_narrative_text
  }
  if (payload.program_type === 'course') payload.diploma_id = null
  if (payload.program_type === 'diploma') payload.course_id = null
  return payload
}

function mapEnrollment(row) {
  if (!row) return null
  const status = row.status === 'inactive' ? 'inactive' : 'active'
  return {
    ...row,
    status,
    enrollment_date: row.enrolled_at,
  }
}

function mapPayment(row, enrollmentById: any = {}) {
  if (!row) return null
  const enr = enrollmentById[row.enrollment_id]
  const note = row.note != null ? String(row.note).trim() : ''
  const amount = Number(row.amount)
  // Trust the DB flag only — never infer registration fees from a hard-coded amount.
  const isReg = row.is_registration_fee === true

  let monthPaid = null
  if (!isReg) {
    if (/^\d{4}-\d{2}/.test(note)) monthPaid = note.slice(0, 7)
    else if (row.paid_at) monthPaid = String(row.paid_at).slice(0, 7)
  }

  return {
    ...row,
    student_id: enr?.student_id ?? row.student_id ?? null,
    class_id: enr?.class_id ?? row.class_id ?? null,
    payment_date: row.paid_at,
    amount,
    status: row.status || 'completed',
    is_registration_fee: Boolean(isReg),
    month_paid: monthPaid,
    notes: note || null,
  }
}

function mapAttendance(row, sessionById: any = {}) {
  if (!row) return null
  const sess = sessionById[row.session_id]
  return {
    ...row,
    class_id: sess?.class_id ?? row.class_id,
    date: sess?.session_date ?? row.date,
  }
}

function mapSettlement(row, ctx: any = {}) {
  if (!row) return null
  const payment = ctx.paymentById?.[row.payment_id]
  const classRow = ctx.classById?.[row.class_id]
  const studentId = payment?.student_id ?? row.student_id ?? null
  const student = studentId ? ctx.profileById?.[studentId] : null
  const engagement = row.consultancy_payment_id ? ctx.engagementByConsultancyPaymentId?.[row.consultancy_payment_id] : null
  const settlementType =
    row.settlement_type === 'fixed_fee' ? 'fixed_fee'
      : row.settlement_type === 'consultancy' ? 'consultancy'
      : row.settlement_type === 'adjustment' ? 'adjustment'
      : 'commission'
  return {
    ...row,
    instructor_id: row.instructor_id,
    student_id: studentId,
    amount: Number(row.amount),
    rate: Number(row.rate),
    settlement_type: settlementType,
    class: classRow
      ? { id: classRow.id, name: classRow.name }
      : engagement
        ? { id: null, name: `${engagement.client_name} — ${engagement.program_name}` }
        : null,
    class_id: row.class_id,
    student: student
      ? { id: student.id, name: student.full_name || student.name, student_code: student.student_code || student.email?.split('@')[0]?.toUpperCase() }
      : null,
    payment: payment ? { id: payment.id, amount: Number(payment.amount) } : null,
  }
}

async function enrichSettlements(rows) {
  if (!rows?.length) return []
  const paymentIds = [...new Set(rows.map((r) => r.payment_id).filter(Boolean))]
  const classIds = [...new Set(rows.map((r) => r.class_id).filter(Boolean))]
  const consultancyPaymentIds = [...new Set(rows.map((r) => r.consultancy_payment_id).filter(Boolean))]

  const [paymentsRes, classesRes, consultancyPaymentsRes] = await Promise.all([
    paymentIds.length
      ? supabase.from('payments').select('id, amount, enrollment_id').in('id', paymentIds)
      : Promise.resolve({ data: [] }),
    classIds.length
      ? supabase.from('classes').select('id, name').in('id', classIds)
      : Promise.resolve({ data: [] }),
    consultancyPaymentIds.length
      ? supabase.from('consultancy_payments').select('id, amount, engagement_id').in('id', consultancyPaymentIds)
      : Promise.resolve({ data: [] }),
  ])

  const engagementIds = [
    ...new Set((consultancyPaymentsRes.data || []).map((p) => p.engagement_id).filter(Boolean)),
  ]
  const engagementsRes = engagementIds.length
    ? await supabase.from('consultancy_engagements').select('id, client_name, program_name').in('id', engagementIds)
    : { data: [] }
  const engagementById = Object.fromEntries((engagementsRes.data || []).map((e) => [e.id, e]))
  const engagementByConsultancyPaymentId = Object.fromEntries(
    (consultancyPaymentsRes.data || [])
      .filter((p) => engagementById[p.engagement_id])
      .map((p) => [p.id, engagementById[p.engagement_id]])
  )

  const enrollmentIds = [
    ...new Set((paymentsRes.data || []).map((p) => p.enrollment_id).filter(Boolean)),
  ]
  const enrollmentsRes = enrollmentIds.length
    ? await supabase.from('enrollments').select('id, student_id').in('id', enrollmentIds)
    : { data: [] }

  const studentIds = [
    ...new Set((enrollmentsRes.data || []).map((e) => e.student_id).filter(Boolean)),
  ]
  const profilesRes = studentIds.length
    ? await supabase.from('profiles').select('id, full_name, email, student_code').in('id', studentIds)
    : { data: [] }

  const enrollmentById = Object.fromEntries((enrollmentsRes.data || []).map((e) => [e.id, e]))
  const paymentById = Object.fromEntries(
    (paymentsRes.data || []).map((p) => [
      p.id,
      {
        ...p,
        student_id: enrollmentById[p.enrollment_id]?.student_id ?? null,
      },
    ])
  )
  const classById = Object.fromEntries((classesRes.data || []).map((c) => [c.id, c]))
  const profileById = Object.fromEntries((profilesRes.data || []).map((p) => [p.id, p]))

  return rows.map((r) => mapSettlement(r, { paymentById, classById, profileById, engagementByConsultancyPaymentId }))
}

// --- Session helpers (legacy names kept for AuthContext migration) ---
export function getMockSession() {
  return null
}

export function setMockSession(_user) {
  /* no-op: Supabase persists session */
}

export function resetMockStore() {
  /* no-op */
}

export function getStoreSnapshot() {
  return {}
}

// --- Auth ---
export const verifyStudentCredentials = async (email, password) => {
  const { data, error } = await supabase.auth.signInWithPassword({ email, password })
  if (error) return { success: false, error: 'AUTH.INVALID_CREDENTIALS' }
  return {
    success: true,
    user: data.user,
    session: data.session,
  }
}

export const getEmailByUsername = async (username, subdomain) => {
  if (!username) return null
  const { data, error } = await supabase.rpc('resolve_login_email', {
    p_identifier: String(username).trim(),
    p_subdomain: String(subdomain || '').trim().toLowerCase() || null,
  })
  if (error || !data) return null
  return String(data)
}

export const createNewUser = async (data) => {
  const email = data.email
  const password = data.password
  const meta = data.user_metadata || {}
  const role = meta.role || data.role || 'student'
  const full_name = meta.name || meta.full_name || data.full_name || email

  // Ensure a usable access token before Edge Function invoke (avoids stale JWT 401s).
  // Skip refresh when the token still has >2 min left — bulk import was refreshing
  // once per student and freezing the UI on slow networks.
  let {
    data: { session },
  } = await supabase.auth.getSession()
  if (!session?.access_token) throw new Error('Must be logged in to create users')

  const expiresAtMs = Number(session.expires_at || 0) * 1000
  const needsRefresh = !expiresAtMs || expiresAtMs - Date.now() < 120_000
  if (needsRefresh) {
    const { data: refreshed, error: refreshErr } = await supabase.auth.refreshSession()
    if (!refreshErr && refreshed.session?.access_token) {
      session = refreshed.session
    }
  }

  const settlementModel =
    meta.settlement_model === 'fixed_fee' || data.settlement_model === 'fixed_fee'
      ? 'fixed_fee'
      : 'commission'
  const fixedFeeAmount = Math.max(
    0,
    Number(meta.fixed_fee_amount ?? data.fixed_fee_amount ?? 0) || 0,
  )
  const uniqueRateRaw = meta.instructor_commission_rate ?? data.instructor_commission_rate
  const instructorCommissionRate =
    role === 'instructor' && settlementModel === 'commission' && uniqueRateRaw != null && uniqueRateRaw !== ''
      ? Math.min(1, Math.max(0, Number(uniqueRateRaw)))
      : null

  const { data: result, error } = await supabase.functions.invoke('create-user', {
    headers: { Authorization: `Bearer ${session.access_token}` },
    body: {
      email,
      password,
      full_name,
      role,
      phone: meta.phone || data.phone || null,
      student_code: data.student_code || meta.student_code || null,
      university: data.university ?? data.university_name ?? meta.university ?? null,
      faculty: data.faculty ?? meta.faculty ?? null,
      year_of_study: data.year ?? data.year_of_study ?? meta.year_of_study ?? null,
      affiliate_id:
        data.affiliate_id && data.affiliate_id !== 'none'
          ? data.affiliate_id
          : meta.affiliate_id && meta.affiliate_id !== 'none'
            ? meta.affiliate_id
            : null,
      skipWelcomeEmail: data.skipWelcomeEmail === true,
      settlement_model: role === 'instructor' ? settlementModel : undefined,
      fixed_fee_amount: role === 'instructor' ? fixedFeeAmount : undefined,
      instructor_commission_rate: role === 'instructor' ? instructorCommissionRate : undefined,
    },
  })

  // Prefer JSON body from the Edge Function (even on non-2xx)
  let payload = result
  if (error) {
    try {
      const ctx = error.context
      if (ctx && typeof ctx.json === 'function') {
        payload = await ctx.json()
      } else if (ctx && typeof ctx.text === 'function') {
        const text = await ctx.text()
        payload = text ? JSON.parse(text) : null
      } else if (typeof result === 'object' && result?.error) {
        payload = result
      }
    } catch {
      /* keep original error */
    }
  }

  // Success-first: if the user was created (id present), never treat as failure.
  // Welcome email is sent by create-user via Resend (immediately on the server).
  if (payload?.id) {
    const createdRole = payload.role || role
    const skipWelcomeEmail =
      data.skipWelcomeEmail === true ||
      createdRole === 'affiliate' ||
      payload.email_skipped === true

    const emailed = Boolean(payload.emailed)
    const emailSkipped = skipWelcomeEmail || Boolean(payload.email_skipped)
    const serverEmailError = String(payload.email_error || '')
    const planEmailBlocked = /PLAN_ENTITLEMENT_REQUIRED/i.test(serverEmailError)
    const emailError = emailed
      ? null
      : planEmailBlocked
        ? serverEmailError
        : emailSkipped
          ? null
          : serverEmailError
            ? 'WELCOME_EMAIL_FAILED'
            : payload.emailed === false
              ? 'WELCOME_EMAIL_FAILED'
              : null

    if (!emailed && !emailSkipped) {
      console.warn('[createNewUser] welcome email failed', payload.email_error)
    }

    return {
      user: {
        id: payload.id,
        email: payload.email,
        user_metadata: {
          name: full_name,
          role: createdRole,
          student_code: payload.student_code || data.student_code || null,
        },
      },
      password: payload.password,
      student_code: payload.student_code || data.student_code || null,
      role: createdRole,
      emailed,
      email_skipped: emailSkipped,
      email_error: emailError,
    }
  }

  const serverMsg = payload?.error || error?.message || null
  if (serverMsg) {
    const raw = String(serverMsg)
    const lower = raw.toLowerCase()
    console.error('[createNewUser] edge error', { raw, payload, invokeError: error?.message })
    if (
      lower.includes('user_account_exists') ||
      lower.includes('already been registered') ||
      lower.includes('already registered') ||
      lower.includes('already exists') ||
      lower.includes('user already') ||
      lower.includes('duplicate') ||
      lower.includes('email_exists')
    ) {
      throw new Error('USER_ACCOUNT_EXISTS')
    }
    if (lower.includes('phone_required')) {
      throw new Error('PHONE_REQUIRED')
    }
    if (lower.includes('student_id_exists')) {
      throw new Error('STUDENT_ID_EXISTS')
    }
    if (lower.includes('unauthorized') || lower.includes('invalid or expired session')) {
      throw new Error('SESSION_EXPIRED')
    }
    if (lower.includes('staff may only create student')) {
      throw new Error('FORBIDDEN_ROLE')
    }
    if (
      lower.includes('student_id_too_short') ||
      lower.includes('password should be at least') ||
      /at least \d+ characters/.test(lower)
    ) {
      throw new Error('STUDENT_ID_TOO_SHORT')
    }
    if (lower.includes('student_id_required')) {
      throw new Error('STUDENT_ID_REQUIRED')
    }
    if (lower.includes('student_password_failed')) {
      throw new Error('STUDENT_PASSWORD_FAILED')
    }
    if (lower.includes('tenant_suspended') || lower.includes('auth.tenant_suspended')) {
      throw new Error('AUTH.TENANT_SUSPENDED')
    }
    if (lower.includes('not allowed') || lower.includes('forbidden')) {
      throw new Error('FORBIDDEN')
    }
    // Auth Admin / service-role misconfig — never expose internals to the client
    if (lower.includes('bad_jwt') || lower.includes('unrecognized jwt kid') || lower.includes('service role')) {
      throw new Error('SERVER_AUTH_MISCONFIGURED')
    }
    // Keep a short server hint for mapError (avoids blank "Something went wrong")
    const hint = raw.replace(/^Error:\s*/i, '').trim().slice(0, 180)
    throw new Error(hint ? `UNEXPECTED: ${hint}` : 'UNEXPECTED')
  }

  console.error('[createNewUser] empty failure', { result, error })
  throw new Error('UNEXPECTED: No response from create-user')
}

export const updateUser = async (userId, data) => {
  const {
    data: { user: me },
  } = await supabase.auth.getUser()
  if (!me) throw new Error('UNAUTHORIZED')

  const email = data.email ? String(data.email).trim().toLowerCase() : ''
  const password = data.password ? String(data.password) : ''
  const fullName = data.name || data.full_name || ''
  const isSelf = me.id === userId
  const needsAdminAuthUpdate = Boolean(email || password) && !isSelf

  // Tenant admin changing another user's login email/password → Edge Function
  // (auth.users requires service role; profiles.email alone would desync login)
  if (needsAdminAuthUpdate) {
    let {
      data: { session },
    } = await supabase.auth.getSession()
    if (!session?.access_token) throw new Error('UNAUTHORIZED')

    const { data: refreshed } = await supabase.auth.refreshSession()
    if (refreshed.session?.access_token) session = refreshed.session

    const { data: result, error } = await supabase.functions.invoke('update-user', {
      headers: { Authorization: `Bearer ${session.access_token}` },
      body: {
        user_id: userId,
        email: email || undefined,
        password: password || undefined,
        full_name: fullName || undefined,
      },
    })

    let payload = result
    if (error) {
      try {
        const ctx = error.context
        if (ctx && typeof ctx.json === 'function') payload = await ctx.json()
      } catch {
        /* keep */
      }
    }

    if (payload?.ok || payload?.id) {
      const extra: any = {}
      if (data.settlement_model !== undefined) {
        extra.settlement_model =
          data.settlement_model === 'fixed_fee' ? 'fixed_fee' : 'commission'
      }
      if (data.fixed_fee_amount !== undefined) {
        extra.fixed_fee_amount = Math.max(0, Number(data.fixed_fee_amount) || 0)
      }
      if (data.instructor_commission_rate !== undefined) {
        extra.instructor_commission_rate =
          data.instructor_commission_rate == null || data.instructor_commission_rate === ''
            ? null
            : Math.min(1, Math.max(0, Number(data.instructor_commission_rate)))
      }
      if (fullName) extra.full_name = fullName
      if (Object.keys(extra).length > 0) {
        await supabase.from('profiles').update(extra).eq('id', userId)
      }
      if (data.settlement_model !== undefined || data.fixed_fee_amount !== undefined || data.instructor_commission_rate !== undefined) {
        await applyInstructorSettlementToClasses(
          userId,
          data.settlement_model,
          data.fixed_fee_amount,
          data.instructor_commission_rate
        )
      }
      return getProfile(userId)
    }

    const msg = String(payload?.error || error?.message || '')
    const lower = msg.toLowerCase()
    if (lower.includes('already in use') || lower.includes('already been registered')) {
      throw new Error('EMAIL_IN_USE')
    }
    if (lower.includes('unauthorized') || lower.includes('invalid or expired')) {
      throw new Error('SESSION_EXPIRED')
    }
    if (lower.includes('only admin') || lower.includes('forbidden') || lower.includes('cross-tenant')) {
      throw new Error('FORBIDDEN')
    }
    if (lower.includes('not found')) throw new Error('NOT_FOUND')
    if (msg) throw new Error(msg)
    throw new Error('UPDATE_FAILED')
  }

  // Self password change — Auth API only (never store password on profiles)
  if (password) {
    if (!isSelf) throw new Error('FORBIDDEN')
    const { error: pwErr } = await supabase.auth.updateUser({ password })
    if (pwErr) throw pwErr
  }

  // Self email change (confirmation email may be required by Auth settings)
  if (email && isSelf) {
    const { error: emailErr } = await supabase.auth.updateUser({ email })
    if (emailErr) throw emailErr
  }

  const updates: any = {}
  if (fullName) updates.full_name = fullName
  if (email) updates.email = email
  if (data.phone !== undefined) updates.phone = data.phone
  if (data.status) updates.status = data.status
  if (data.role) updates.role = data.role
  if (data.valid_until !== undefined) updates.valid_until = data.valid_until
  if (data.avatar_url !== undefined) updates.avatar_url = data.avatar_url
  if (data.settlement_model !== undefined) {
    updates.settlement_model =
      data.settlement_model === 'fixed_fee' ? 'fixed_fee' : 'commission'
  }
  if (data.fixed_fee_amount !== undefined) {
    updates.fixed_fee_amount = Math.max(0, Number(data.fixed_fee_amount) || 0)
  }
  if (data.instructor_commission_rate !== undefined) {
    updates.instructor_commission_rate =
      data.instructor_commission_rate == null || data.instructor_commission_rate === ''
        ? null
        : Math.min(1, Math.max(0, Number(data.instructor_commission_rate)))
  }

  if (Object.keys(updates).length === 0) {
    return getProfile(userId)
  }

  const { data: row, error } = await supabase
    .from('profiles')
    .update(updates)
    .eq('id', userId)
    .select()
    .single()
  if (error) throw error

  if (data.settlement_model !== undefined || data.fixed_fee_amount !== undefined || data.instructor_commission_rate !== undefined) {
    await applyInstructorSettlementToClasses(
      userId,
      updates.settlement_model ?? data.settlement_model,
      updates.fixed_fee_amount ?? data.fixed_fee_amount,
      data.instructor_commission_rate
    )
  }

  return mapProfile(row)
}

/** When admin changes an instructor's default pay, apply it to their classes. */
const applyInstructorSettlementToClasses = async (
  instructorId,
  settlementModel,
  fixedFeeAmount,
  uniqueCommissionRate
) => {
  if (!instructorId) return
  const me = await getMyProfile()
  if (!me?.institution_id) return

  const model =
    settlementModel === 'fixed_fee' || settlementModel === 'commission' ? settlementModel : null
  const fee = Math.max(0, Number(fixedFeeAmount) || 0)

  if (model === 'fixed_fee') {
    const { error } = await supabase
      .from('classes')
      .update({
        settlement_model: 'fixed_fee',
        instructor_fixed_fee: fee,
      })
      .is('archived_at', null)
      .eq('instructor_id', instructorId)
      .eq('institution_id', me.institution_id)
    if (error) throw error
    return
  }

  let commissionRate = null
  if (uniqueCommissionRate != null && uniqueCommissionRate !== '') {
    commissionRate = Math.min(1, Math.max(0, Number(uniqueCommissionRate)))
  } else {
    const { data: inst } = await supabase
      .from('institutions')
      .select('default_instructor_commission_rate')
      .eq('id', me.institution_id)
      .maybeSingle()
    commissionRate = Math.min(1, Math.max(0, Number(inst?.default_instructor_commission_rate) || 0))
  }

  const payload: any = {
    instructor_fixed_fee: 0,
    commission_rate: commissionRate,
  }
  if (model === 'commission') payload.settlement_model = 'commission'

  let query = supabase
    .from('classes')
    .update(payload)
    .is('archived_at', null)
    .eq('instructor_id', instructorId)
    .eq('institution_id', me.institution_id)

  if (model !== 'commission') {
    query = query.eq('settlement_model', 'commission')
  }

  const { error } = await query
  if (error) throw error
}

export const deleteUser = async (userId) => {
  let {
    data: { session },
  } = await supabase.auth.getSession()
  if (!session?.access_token) throw new Error('UNAUTHORIZED')

  const { data: refreshed } = await supabase.auth.refreshSession()
  if (refreshed.session?.access_token) session = refreshed.session

  const { data: result, error } = await supabase.functions.invoke('delete-user', {
    headers: { Authorization: `Bearer ${session.access_token}` },
    body: { user_id: userId },
  })

  let payload = result
  if (error) {
    try {
      const ctx = error.context
      if (ctx && typeof ctx.json === 'function') payload = await ctx.json()
    } catch {
      /* keep */
    }
  }

  if (payload?.ok) return true

  const msg = payload?.error || error?.message || ''
  const lower = String(msg).toLowerCase()
  if (lower.includes('not found') || lower.includes('404')) {
    throw new Error('NOT_FOUND')
  }
  if (lower.includes('unauthorized') || lower.includes('invalid or expired')) {
    throw new Error('SESSION_EXPIRED')
  }
  if (lower.includes('forbidden') || lower.includes('not allowed') || lower.includes('only admin')) {
    throw new Error('FORBIDDEN')
  }
  throw new Error('DELETION_FAILED')
}

export const fetchAllUsers = async () => getAllProfiles()

export const getAllProfiles = async () => {
  // Page past Supabase's 1000-row cap, or older staff vanish from the lists
  const data = await fetchAllPaged(() =>
    supabase
      .from('profiles')
      .select('*')
      .order('created_at', { ascending: false })
      .order('id', { ascending: false }),
  )
  return data.map(mapProfile)
}

export const getProfile = async (id) => {
  const { data, error } = await supabase.from('profiles').select('*').eq('id', id).maybeSingle()
  if (error) throw error
  return mapProfile(data)
}

export const updateProfile = async (userId, updates) => updateUser(userId, updates)

export const linkStudentToProfile = async (_studentId, _profileId) => true

// --- Students (profiles where role = student) ---
export const getStudents = async () => {
  const data = await fetchAllPaged(() =>
    supabase
      .from('profiles')
      .select('*')
      .eq('role', 'student')
      .neq('status', 'suspended')
      .order('created_at', { ascending: false })
      .order('id', { ascending: false }),
  )
  return data.map(mapStudent)
}

export const createStudentWithAutoCode = async (data) => {
  const result = await createNewUser({
    email: data.email,
    password: data.password,
    user_metadata: {
      name: data.name || data.full_name,
      role: 'student',
      phone: data.phone,
      student_code: data.student_code,
    },
    phone: data.phone,
    student_code: data.student_code,
    university: data.university ?? data.university_name ?? null,
    faculty: data.faculty ?? null,
    year: data.year ?? data.year_of_study ?? null,
    year_of_study: data.year ?? data.year_of_study ?? null,
    affiliate_id: data.affiliate_id && data.affiliate_id !== 'none' ? data.affiliate_id : null,
    skipWelcomeEmail: data.skipWelcomeEmail === true,
  })
  const code =
    result.student_code ||
    result.user?.user_metadata?.student_code ||
    data.student_code ||
    null
  const student = mapStudent({
    id: result.user.id,
    full_name: data.name || data.full_name,
    email: data.email,
    phone: data.phone || null,
    university: data.university ?? data.university_name ?? null,
    faculty: data.faculty ?? null,
    year_of_study: data.year ?? data.year_of_study ?? null,
    affiliate_id: data.affiliate_id && data.affiliate_id !== 'none' ? data.affiliate_id : null,
    created_at: new Date().toISOString(),
    status: 'approved',
    role: 'student',
    student_code: code,
  })
  return {
    ...student,
    password: result.password || code || student.student_code,
    emailed: result.emailed,
    email_skipped: result.email_skipped,
    email_error: result.email_error,
  }
}

export const registerManualStudent = async (data) => {
  // Education + affiliate are written by create-user in one step (no follow-up PATCH).
  const student = await createStudentWithAutoCode(data)
  if (data.class_id && data.class_id !== 'none') {
    await createEnrollment({
      student_id: student.id,
      class_id: data.class_id,
      discount_amount: Number(data.discount_amount ?? 0),
    })
  }
  return student
}

export const createStudent = createStudentWithAutoCode
export const addStudent = createStudentWithAutoCode

export const updateStudent = async (id, data) => {
  const updates: any = {}
  if (data.name || data.full_name) updates.full_name = data.name || data.full_name
  if (data.email) updates.email = data.email
  if (data.phone !== undefined) updates.phone = data.phone
  if (data.status) updates.status = data.status
  if (data.avatar_url !== undefined) updates.avatar_url = data.avatar_url
  if (data.university !== undefined || data.university_name !== undefined) {
    updates.university = data.university ?? data.university_name ?? null
  }
  if (data.faculty !== undefined) updates.faculty = data.faculty || null
  if (data.year !== undefined || data.year_of_study !== undefined) {
    updates.year_of_study = data.year ?? data.year_of_study ?? null
  }
  // Prefer assignStudentAffiliate when commissions must resync; this keeps a simple path for callers that only set attribution.
  if (data.affiliate_id !== undefined) {
    updates.affiliate_id =
      data.affiliate_id && data.affiliate_id !== 'none' ? data.affiliate_id : null
  }
  const { data: row, error } = await supabase.from('profiles').update(updates).eq('id', id).select().single()
  if (error) throw error
  return mapStudent(row)
}

export const updateStudentProfile = updateStudent

/** Admin/staff: assign or clear affiliate and resync commission settlements. */
export const assignStudentAffiliate = async (studentId, affiliateId) => {
  const affiliate =
    affiliateId && affiliateId !== 'none' ? affiliateId : null
  const { data, error } = await supabase.rpc('assign_student_affiliate', {
    p_student_id: studentId,
    p_affiliate_id: affiliate,
  })
  if (error) throw error
  return mapStudent(data)
}

export const deleteStudent = async (studentId) => {
  // PRD: Admin has Delete on student registration — hard-delete via Edge Function
  return deleteUser(studentId)
}

export const getStudentByProfileId = async (profileId) => {
  const { data, error } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', profileId)
    .eq('role', 'student')
    .maybeSingle()
  if (error) throw error
  return mapStudent(data)
}

export const getStudentByNameAndPhone = async (name, phone) => {
  let query = supabase.from('profiles').select('*').eq('role', 'student')
  if (phone) query = query.eq('phone', phone.trim())
  const { data, error } = await query.limit(20)
  if (error) throw error
  const match = (data || []).find((s) => {
    const nameMatch = !name || s.full_name?.toLowerCase() === name.trim().toLowerCase()
    const phoneMatch = !phone || s.phone === phone.trim()
    return nameMatch && phoneMatch
  })
  return mapStudent(match || null)
}

export const findStudentByPhone = async (phone) => {
  if (!phone) return null
  const { data, error } = await supabase
    .from('profiles')
    .select('*')
    .eq('role', 'student')
    .eq('phone', phone.trim())
    .maybeSingle()
  if (error) throw error
  return mapStudent(data)
}

export const findStudentByEmail = async (email) => {
  const key = String(email || '').trim().toLowerCase()
  if (!key) return null
  const { data, error } = await supabase
    .from('profiles')
    .select('*')
    .eq('role', 'student')
    .eq('email', key)
    .maybeSingle()
  if (error) throw error
  return mapStudent(data)
}

export const updateStudentAndProfile = async (studentId, profileId, updates) => {
  const id = profileId || studentId
  return updateStudent(id, updates)
}

/** Employee ID printed on instructor/staff cards: INST-XXXXXX / STF-XXXXXX */
export const isStaffEmployeeCode = (identifier) =>
  /^(INST|STF|EMP)-[0-9A-Fa-f]{6,12}$/i.test(String(identifier || '').trim())

export const buildEmployeeIdCode = (role, userId) => {
  const suffix = String(userId || '').substring(0, 6).toUpperCase()
  const r = String(role || '').toLowerCase()
  if (r === 'instructor') return `INST-${suffix}`
  if (r === 'staff' || r === 'admin') return `STF-${suffix}`
  return `EMP-${suffix}`
}

export const verifyStaffProfile = async (identifier, subdomain) => {
  const raw = String(identifier || '').trim()
  if (!isStaffEmployeeCode(raw)) return { valid: false, data: null }

  const slug = String(subdomain || '').trim().toLowerCase()
  const { data, error } = await supabase.rpc('verify_staff_identity', {
    p_identifier: raw,
    p_subdomain: slug || null,
  })
  if (error) throw error
  if (!data?.valid) return { valid: false, data: null }

  const assignments = Array.isArray(data.assignments) ? data.assignments : []
  const roleLabel =
    data.role === 'instructor' ? 'Instructor' : data.role === 'admin' ? 'Admin' : 'Staff'

  return {
    valid: true,
    data: {
      kind: 'staff',
      id: data.employee_code,
      name: data.full_name,
      employee_code: data.employee_code,
      role: data.role,
      role_label: roleLabel,
      department: data.department || 'General',
      email: null,
      institution_name: data.institution_name,
      institution_logo_url: data.institution_logo_url,
      institution_subdomain: data.institution_subdomain,
      theme_primary: data.theme_primary,
      theme_accent: data.theme_accent,
      avatar_url: data.avatar_url || null,
      valid_until: data.valid_until || null,
      assignments,
      academic_status: 'Verified',
    },
  }
}

export const verifyStudentProfile = async (identifier, subdomain) => {
  const raw = String(identifier || '').trim()
  if (raw.length < 3) return { valid: false, data: null }

  // Student code only — never email or UUID on the public verify path.
  if (raw.includes('@')) return { valid: false, data: null }
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) {
    return { valid: false, data: null }
  }

  // Instructor / staff employee codes use a dedicated RPC.
  if (isStaffEmployeeCode(raw)) {
    return verifyStaffProfile(raw, subdomain)
  }

  const slug = String(subdomain || '').trim().toLowerCase()

  const { data, error } = await supabase.rpc('verify_student_identity', {
    p_identifier: raw,
    p_subdomain: slug || null,
  })
  if (error) throw error

  if (!data?.valid) return { valid: false, data: null }

  const enrollments = Array.isArray(data.enrollments) ? data.enrollments : []

  return {
    valid: true,
    data: {
      kind: 'student',
      id: data.student_code,
      name: data.student_name,
      student_code: data.student_code,
      email: null,
      academic_status: data.academic_status,
      institution_name: data.institution_name,
      institution_logo_url: data.institution_logo_url,
      institution_subdomain: data.institution_subdomain,
      theme_primary: data.theme_primary,
      theme_accent: data.theme_accent,
      class_name: data.class_name,
      program_name: data.program_name || data.class_name,
      program_type: data.program_type,
      avatar_url: data.avatar_url || null,
      enrollments,
    },
  }
}

export const uploadAvatar = async (file, userId) => {
  if (!file) throw new Error('MISSING_FILE')
  // Phone photos are often over the bucket's 2MB limit: downscale them first.
  file = await shrinkImage(file)

  const allowed = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif']
  const type = String(file.type || '').toLowerCase()
  if (type && !allowed.includes(type)) {
    throw new Error('INVALID_IMAGE_TYPE')
  }
  if (file.size > 2 * 1024 * 1024) {
    throw new Error('FILE_TOO_LARGE')
  }

  const {
    data: { user: me },
  } = await supabase.auth.getUser()
  if (!me) throw new Error('UNAUTHORIZED')

  const targetUserId = userId || me.id

  // Resolve tenant folder for storage path
  let institutionFolder = 'platform'
  const { data: targetProfile } = await supabase
    .from('profiles')
    .select('id, institution_id')
    .eq('id', targetUserId)
    .maybeSingle()

  if (targetProfile?.institution_id) {
    institutionFolder = targetProfile.institution_id
  } else if (me.id === targetUserId) {
    const { data: myProfile } = await supabase
      .from('profiles')
      .select('institution_id')
      .eq('id', me.id)
      .maybeSingle()
    institutionFolder = myProfile?.institution_id || 'platform'
  }

  const extFromName = String(file.name || '').split('.').pop()?.toLowerCase()
  const extFromType = type.replace('image/', '').replace('jpeg', 'jpg')
  let ext = extFromName || extFromType || 'png'
  if (!['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext)) ext = 'png'
  if (ext === 'jpeg') ext = 'jpg'

  const path = `${institutionFolder}/${targetUserId}/avatar-${Date.now()}.${ext}`

  const { error: upErr } = await supabase.storage.from('avatars').upload(path, file, {
    upsert: true,
    contentType: type || `image/${ext}`,
    cacheControl: '3600',
  })
  if (upErr) {
    console.error('[uploadAvatar]', upErr.message)
    throw new Error('UPLOAD_FAILED')
  }

  const { data } = supabase.storage.from('avatars').getPublicUrl(path)
  const publicUrl = data?.publicUrl
  if (!publicUrl) throw new Error('UPLOAD_FAILED')

  // Persist on profile immediately so ID cards / header refresh correctly
  const { error: profileErr } = await supabase
    .from('profiles')
    .update({ avatar_url: publicUrl })
    .eq('id', targetUserId)
  if (profileErr) {
    console.error('[uploadAvatar] profile update', profileErr.message)
    throw new Error('SAVE_FAILED')
  }

  return publicUrl
}

export const removeAvatar = async (userId) => {
  const {
    data: { user: me },
  } = await supabase.auth.getUser()
  if (!me) throw new Error('UNAUTHORIZED')
  const targetUserId = userId || me.id

  const { error } = await supabase
    .from('profiles')
    .update({ avatar_url: null })
    .eq('id', targetUserId)
  if (error) throw error
  return true
}

export const uploadStudentProfileImage = async (file, userId) => uploadAvatar(file, userId)

/** Extract storage object path from a stored path or legacy public URL. */
export const assignmentStoragePath = (pathOrUrl) => {
  if (!pathOrUrl) return null
  const raw = String(pathOrUrl).trim()
  if (!raw) return null
  if (!/^https?:\/\//i.test(raw)) {
    return raw.replace(/^\/+/, '')
  }
  try {
    const u = new URL(raw)
    const marker = '/storage/v1/object/public/assignments/'
    const signedMarker = '/storage/v1/object/sign/assignments/'
    const authMarker = '/storage/v1/object/authenticated/assignments/'
    for (const m of [marker, signedMarker, authMarker]) {
      const idx = u.pathname.indexOf(m)
      if (idx >= 0) {
        return decodeURIComponent(u.pathname.slice(idx + m.length).split('?')[0])
      }
    }
  } catch {
    /* ignore */
  }
  return null
}

/** Signed download URL for a private assignments-bucket object (path or legacy public URL). */
export const resolveAssignmentFileUrl = async (pathOrUrl, expiresIn = 3600) => {
  const path = assignmentStoragePath(pathOrUrl)
  if (!path) return pathOrUrl || null
  const { data, error } = await supabase.storage.from('assignments').createSignedUrl(path, expiresIn)
  if (error || !data?.signedUrl) {
    console.error('[resolveAssignmentFileUrl]', error?.message || 'no url')
    throw new Error('ASSIGNMENT_FILE_URL_FAILED')
  }
  return data.signedUrl
}

/** Upload assignment attachment (PDF, Word, images, etc.) for instructor or student.
 *  Returns the storage path (bucket is private — use resolveAssignmentFileUrl to download). */
export const uploadAssignmentFile = async (file, folderHint = 'assignments') => {
  if (!file) throw new Error('MISSING_FILE')
  if (file.size > 10 * 1024 * 1024) throw new Error('ASSIGNMENT_FILE_TOO_LARGE')

  const me = await getMyProfile()
  if (!me) throw new Error('UNAUTHORIZED')
  if (!me.institution_id) throw new Error('FORBIDDEN')

  const rawExt = String(file.name || '').split('.').pop()?.toLowerCase() || 'bin'
  const safeExt = rawExt.replace(/[^a-z0-9]/g, '') || 'bin'
  const hint = String(folderHint || 'file').replace(/[^a-z0-9_-]/gi, '_')
  // Path must be: {institution_id}/{user_id}/{filename}  (RLS on storage.objects)
  const path = `${me.institution_id}/${me.id}/${hint}-${Date.now()}.${safeExt}`

  const contentType =
    file.type ||
    (safeExt === 'txt'
      ? 'text/plain'
      : safeExt === 'pdf'
        ? 'application/pdf'
        : 'application/octet-stream')

  const { error: upErr } = await supabase.storage.from('assignments').upload(path, file, {
    upsert: true,
    contentType,
    cacheControl: '3600',
  })
  if (upErr) {
    console.error('[uploadAssignmentFile]', upErr.message)
    throw new Error('ASSIGNMENT_UPLOAD_FAILED')
  }

  return path
}

const ALLOWED_ASSET_KINDS = new Set([
  'logo',
  'stamp',
  'seal',
  'signature',
  'watermark',
  'hero',
  'grading_key',
  'program',
  'team',
  'cert_builder',
])
const ALLOWED_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'])
const MAX_ASSET_BYTES = 5 * 1024 * 1024

/**
 * Persist institution branding assets under {institution_id}/{kind}-*.{ext}.
 * institutionId is taken from the authenticated profile — never trusted from callers alone.
 */
export const uploadInstitutionAsset = async (file, kind = 'logo') => {
  const me = await getMyProfile()
  if (!me?.institution_id || me.role !== 'admin') throw new Error('FORBIDDEN')
  if (!file) throw new Error('MISSING_FILE')
  const assetKind = String(kind || 'logo').toLowerCase()
  if (!ALLOWED_ASSET_KINDS.has(assetKind)) throw new Error('INVALID_ASSET_KIND')
  if (file.size > MAX_ASSET_BYTES) throw new Error('FILE_TOO_LARGE')
  const mime = String(file.type || '').toLowerCase()
  if (mime && !ALLOWED_IMAGE_MIME.has(mime)) throw new Error('INVALID_FILE_TYPE')
  if ((assetKind === 'hero' || assetKind === 'program' || assetKind === 'team') && mime === 'image/svg+xml') {
    throw new Error('INVALID_FILE_TYPE')
  }

  const ext = String(file.name || 'png').split('.').pop()?.toLowerCase() || 'png'
  const safeExt = ['png', 'jpg', 'jpeg', 'webp', 'svg'].includes(ext) ? ext : 'png'
  if ((assetKind === 'hero' || assetKind === 'program' || assetKind === 'team') && safeExt === 'svg') {
    throw new Error('INVALID_FILE_TYPE')
  }
  const path = `${me.institution_id}/${assetKind}-${Date.now()}.${safeExt}`

  const { error } = await supabase.storage.from('institution-assets').upload(path, file, {
    upsert: true,
    cacheControl: '0',
    contentType: mime || `image/${safeExt === 'jpg' ? 'jpeg' : safeExt}`,
  })
  if (error) throw error

  const { data } = supabase.storage.from('institution-assets').getPublicUrl(path)
  return data?.publicUrl || null
}

/** @deprecated Prefer uploadInstitutionAsset(file, 'logo') */
export const uploadInstitutionLogo = async (file, _institutionId) =>
  uploadInstitutionAsset(file, 'logo')

export const getMyInstitution = async () => {
  const me = await getMyProfile()
  if (!me?.institution_id) return null
  const { data, error } = await supabase
    .from('institutions')
    .select(INST_SELECT)
    .eq('id', me.institution_id)
    .maybeSingle()
  if (error) throw error
  return data
}

/** Persist the active public landing template (institution admin only). */
export const setLandingTemplate = async (templateId, institutionId = null) => {
  const tid = String(templateId || '').trim().toLowerCase()
  if (!LANDING_TEMPLATE_IDS.includes(tid as (typeof LANDING_TEMPLATE_IDS)[number])) {
    throw new Error('INVALID_LANDING_TEMPLATE')
  }
  const { data, error } = await supabase.rpc('set_landing_template', {
    p_template_id: tid,
    p_institution_id: institutionId || null,
  })
  if (error) throw error
  return data
}

export const updateInstitution = async (updates) => {
  const me = await getMyProfile()
  if (!me?.institution_id) throw new Error('FORBIDDEN')
  if (me.role !== 'admin') throw new Error('FORBIDDEN')

  const allowed: any = {}
  if (updates.name !== undefined) allowed.name = String(updates.name).trim()
  if (updates.logo_url !== undefined) allowed.logo_url = updates.logo_url || null
  if (updates.description !== undefined) allowed.description = updates.description || null
  if (updates.email !== undefined) allowed.email = String(updates.email || '').trim().toLowerCase() || null
  if (updates.phone !== undefined) allowed.phone = String(updates.phone || '').trim() || null
  if (updates.address !== undefined) allowed.address = String(updates.address || '').trim() || null
  if (updates.website !== undefined) {
    const site = String(updates.website || '').trim()
    allowed.website = site || null
  }
  if (updates.motto !== undefined) {
    allowed.motto = String(updates.motto || '').trim() || null
  }
  if (updates.theme_primary !== undefined) allowed.theme_primary = updates.theme_primary
  if (updates.theme_accent !== undefined) allowed.theme_accent = updates.theme_accent
  if (updates.theme_tertiary !== undefined) {
    const t = String(updates.theme_tertiary || '').trim()
    allowed.theme_tertiary = t || null
  }
  if (updates.social_whatsapp !== undefined) {
    allowed.social_whatsapp = String(updates.social_whatsapp || '').trim().slice(0, 500) || null
  }
  if (updates.social_facebook !== undefined) {
    allowed.social_facebook = String(updates.social_facebook || '').trim().slice(0, 500) || null
  }
  if (updates.social_tiktok !== undefined) {
    allowed.social_tiktok = String(updates.social_tiktok || '').trim().slice(0, 500) || null
  }
  if (updates.landing_template_id !== undefined) {
    const tid = String(updates.landing_template_id || '').trim().toLowerCase()
    if (!LANDING_TEMPLATE_IDS.includes(tid as (typeof LANDING_TEMPLATE_IDS)[number])) {
      throw new Error('INVALID_LANDING_TEMPLATE')
    }
    allowed.landing_template_id = tid
  }
  if (updates.hero_image_url !== undefined) allowed.hero_image_url = updates.hero_image_url || null
  if (updates.hero_headline !== undefined) {
    allowed.hero_headline = String(updates.hero_headline || '').trim() || null
  }
  if (updates.footer_text !== undefined) {
    allowed.footer_text = String(updates.footer_text || '').trim() || null
  }
  if (updates.landing_content !== undefined) {
    allowed.landing_content = landingContentForSave(updates.landing_content)
  }
  if (updates.affiliate_commission_rate !== undefined) {
    const rate = Number(updates.affiliate_commission_rate)
    if (!Number.isFinite(rate) || rate < 0 || rate > 1) throw new Error('INVALID_AFFILIATE_RATE')
    allowed.affiliate_commission_rate = rate
  }
  if (updates.registration_fee_amount !== undefined) {
    const fee = Number(updates.registration_fee_amount)
    if (!Number.isFinite(fee) || fee < 0) throw new Error('INVALID_REGISTRATION_FEE')
    allowed.registration_fee_amount = fee
  }
  if (updates.default_instructor_commission_rate !== undefined) {
    const rate = Number(updates.default_instructor_commission_rate)
    if (!Number.isFinite(rate) || rate < 0 || rate > 1) throw new Error('INVALID_INSTRUCTOR_RATE')
    allowed.default_instructor_commission_rate = rate
  }
  if (updates.currency !== undefined) {
    const code = String(updates.currency || '')
      .trim()
      .toUpperCase()
    if (!/^[A-Z]{3}$/.test(code)) throw new Error('INVALID_CURRENCY')
    allowed.currency = code
  }
  if (updates.currency_symbol !== undefined) {
    const sym = String(updates.currency_symbol || '').trim()
    if (!sym || sym.length > 8) throw new Error('INVALID_CURRENCY_SYMBOL')
    allowed.currency_symbol = sym
  }
  if (updates.signatory_left_title !== undefined) {
    allowed.signatory_left_title = String(updates.signatory_left_title || '').trim() || 'Academic Registrar'
  }
  if (updates.signatory_right_title !== undefined) {
    allowed.signatory_right_title = String(updates.signatory_right_title || '').trim() || 'Principal'
  }
  if (updates.signatory_left_name !== undefined) {
    allowed.signatory_left_name = String(updates.signatory_left_name || '').trim() || null
  }
  if (updates.signatory_right_name !== undefined) {
    allowed.signatory_right_name = String(updates.signatory_right_name || '').trim() || null
  }
  if (updates.seal_url !== undefined) allowed.seal_url = updates.seal_url || null
  if (updates.signature_url !== undefined) allowed.signature_url = updates.signature_url || null
  if (updates.certificate_footer_text !== undefined) {
    allowed.certificate_footer_text = String(updates.certificate_footer_text || '').trim() || null
  }
  if (updates.transcript_footer_text !== undefined) {
    allowed.transcript_footer_text = String(updates.transcript_footer_text || '').trim() || null
  }
  if (updates.transcript_narrative_text !== undefined) {
    allowed.transcript_narrative_text = String(updates.transcript_narrative_text || '').trim() || null
  }
  if (updates.invoice_footer_text !== undefined) {
    allowed.invoice_footer_text = String(updates.invoice_footer_text || '').trim() || null
  }
  if (updates.certificate_number_start !== undefined || updates.certificate_number_pad !== undefined) {
    const start = Math.floor(Number(updates.certificate_number_start))
    const pad = Math.floor(Number(updates.certificate_number_pad ?? 4))
    if (!Number.isFinite(start) || start < 1 || start > 999999999) {
      throw new Error('INVALID_CERTIFICATE_START')
    }
    if (!Number.isFinite(pad) || pad < 1 || pad > 9) {
      throw new Error('INVALID_CERTIFICATE_START')
    }
    allowed.certificate_number_start = start
    allowed.certificate_number_pad = pad
  }
  if (
    updates.student_id_prefix !== undefined ||
    updates.student_id_start !== undefined ||
    updates.student_id_pad !== undefined
  ) {
    const prefix = String(updates.student_id_prefix ?? '').trim()
    if (!/^[A-Za-z]{0,12}$/.test(prefix)) throw new Error('INVALID_STUDENT_ID_SAMPLE')
    const start = Math.floor(Number(updates.student_id_start))
    const pad = Math.floor(Number(updates.student_id_pad ?? 3))
    if (!Number.isFinite(start) || start < 0 || start > 999999999) {
      throw new Error('INVALID_STUDENT_ID_SAMPLE')
    }
    if (!Number.isFinite(pad) || pad < 1 || pad > 9) {
      throw new Error('INVALID_STUDENT_ID_SAMPLE')
    }
    allowed.student_id_prefix = prefix
    allowed.student_id_start = start
    allowed.student_id_pad = Math.min(9, Math.max(pad, 1))
  }
  if (updates.grading_scale !== undefined) {
    // null clears custom scale (fallback to platform default)
    allowed.grading_scale = updates.grading_scale === null ? null : updates.grading_scale
  }
  // subdomain is provision-time only — never editable by tenant admin via this path

  const { data, error } = await supabase
    .from('institutions')
    .update(allowed)
    .eq('id', me.institution_id)
    .select(INST_SELECT)
    .single()
  if (error) throw error

  // Keep issued transcript/certificate contact lines in sync with Settings
  // (template_snapshot.branding used to freeze the old email forever).
  const brandingTouched = [
    'name',
    'email',
    'phone',
    'address',
    'website',
    'motto',
    'logo_url',
    'seal_url',
    'signature_url',
    'theme_primary',
    'theme_accent',
    'theme_tertiary',
    'signatory_left_title',
    'signatory_right_title',
    'signatory_left_name',
    'signatory_right_name',
    'certificate_footer_text',
    'transcript_footer_text',
    'transcript_narrative_text',
    'invoice_footer_text',
  ].some((k) => allowed[k] !== undefined)
  if (brandingTouched) {
    const { error: brandErr } = await supabase.rpc('refresh_institution_document_branding', {
      p_institution_id: me.institution_id,
    })
    // Ignore until migration 0152 is applied; UI still uses live Settings overlay.
    if (brandErr && !/refresh_institution_document_branding|PGRST202|404/i.test(brandErr.message || '')) {
      console.warn('refresh_institution_document_branding', brandErr.message)
    }
  }

  // Keep class commission_rate aligned with Institution Settings so UI matches settlements
  if (allowed.default_instructor_commission_rate !== undefined) {
    const { data: uniqueInstructors } = await supabase
      .from('profiles')
      .select('id')
      .eq('institution_id', me.institution_id)
      .eq('role', 'instructor')
      .not('instructor_commission_rate', 'is', null)
    const uniqueIds = (uniqueInstructors || []).map((p) => p.id)
    let q = supabase
      .from('classes')
      .update({ commission_rate: allowed.default_instructor_commission_rate })
      .is('archived_at', null)
      .eq('institution_id', me.institution_id)
      .eq('settlement_model', 'commission')
    if (uniqueIds.length > 0) {
      q = q.not('instructor_id', 'in', `(${uniqueIds.join(',')})`)
    }
    await q
  }

  // Complete settings + ensure default document templates (server-side institution_id)
  const requiredOk =
    Boolean(String(data?.name || '').trim()) &&
    Boolean(String(data?.email || '').trim()) &&
    Boolean(String(data?.phone || '').trim()) &&
    Boolean(String(data?.address || '').trim())
  if (requiredOk) {
    const { error: markErr } = await supabase.rpc('mark_institution_settings_complete')
    if (!markErr) {
      const { data: refreshed } = await supabase
        .from('institutions')
        .select(INST_SELECT)
        .eq('id', me.institution_id)
        .single()
      if (refreshed) return refreshed
    }
  }

  return data
}

/** Recompute auto gradebook letter grades after institution grading_scale changes. */
export const resyncInstitutionGradeLetters = async (institutionId) => {
  const { data, error } = await supabase.rpc('resync_institution_grade_letters', {
    p_institution_id: institutionId,
  })
  if (error) throw error
  return data
}

/** Short-lived template cache — get_document_template was millions of RPCs project-wide. */
const _documentTemplateCache = new Map<string, { at: number; data: any }>()
const DOCUMENT_TEMPLATE_TTL_MS = 60_000

export function clearDocumentTemplateCache(documentType: string | null = null) {
  if (!documentType) {
    _documentTemplateCache.clear()
    return
  }
  const key = String(documentType || '').toLowerCase()
  _documentTemplateCache.delete(key)
}

export const getDocumentTemplate = async (documentType) => {
  const type = String(documentType || '').toLowerCase()
  const now = Date.now()
  const hit = _documentTemplateCache.get(type)
  if (hit && now - hit.at < DOCUMENT_TEMPLATE_TTL_MS) {
    return hit.data
  }

  const { data, error } = await supabase.rpc('get_document_template', {
    p_document_type: type,
  })
  if (error) throw error
  _documentTemplateCache.set(type, { at: now, data })
  return data
}

export const upsertDocumentTemplate = async (documentType, updates: any = {}) => {
  const me = await getMyProfile()
  if (!me?.institution_id || me.role !== 'admin') throw new Error('FORBIDDEN')
  const type = String(documentType || '').toLowerCase()
  if (!['certificate', 'transcript', 'invoice'].includes(type)) {
    throw new Error('INVALID_DOCUMENT_TYPE')
  }

  // Ensure row exists (uses cache when warm) then update.
  await getDocumentTemplate(type)

  const payload: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  }
  if (updates.layout_key !== undefined) {
    payload.layout_key = String(updates.layout_key || 'default').trim() || 'default'
  }
  if (updates.config !== undefined) {
    payload.config = updates.config && typeof updates.config === 'object' ? updates.config : {}
  }

  const { data, error } = await supabase
    .from('document_templates')
    .update(payload)
    .eq('institution_id', me.institution_id)
    .eq('document_type', type)
    .select('*')
    .maybeSingle()
  if (error) throw error
  clearDocumentTemplateCache(type)
  return data
}

export type TranscriptWatermarkSettings = {
  /** Custom image URL; empty/null → use institution logo */
  url: string | null
  /** Opacity percent 0–40 */
  opacity: number
  /** Scale percent of page (default 78) */
  scale: number
}

const DEFAULT_WATERMARK_OPACITY = 12
const DEFAULT_WATERMARK_SCALE = 45

function normalizeWatermarkOpacity(raw: unknown): number {
  const n = Number(raw)
  if (!Number.isFinite(n)) return DEFAULT_WATERMARK_OPACITY
  return Math.min(40, Math.max(0, Math.round(n)))
}

function normalizeWatermarkScale(raw: unknown): number {
  const n = Number(raw)
  if (!Number.isFinite(n)) return DEFAULT_WATERMARK_SCALE
  // Migrate previous oversized default (~78–95) down to the compact size.
  if (n >= 70) return DEFAULT_WATERMARK_SCALE
  return Math.min(65, Math.max(25, Math.round(n)))
}

/** Read faint transcript watermark from document_templates.config (no DB column needed). */
export const getTranscriptWatermarkSettings = async (): Promise<TranscriptWatermarkSettings> => {
  const tpl = await getDocumentTemplate('transcript')
  const wm = tpl?.config?.watermark && typeof tpl.config.watermark === 'object' ? tpl.config.watermark : {}
  const url = String(wm?.url || '').trim() || null
  return {
    url,
    opacity: normalizeWatermarkOpacity(wm?.opacity),
    scale: normalizeWatermarkScale(wm?.scale),
  }
}

/** Save watermark into transcript template config (merge; keeps logo_builder etc.). */
export const saveTranscriptWatermarkSettings = async (patch: {
  url?: string | null
  opacity?: number
  scale?: number
}): Promise<TranscriptWatermarkSettings> => {
  const tpl = await getDocumentTemplate('transcript')
  const prevConfig = tpl?.config && typeof tpl.config === 'object' ? { ...tpl.config } : {}
  const prevWm =
    prevConfig.watermark && typeof prevConfig.watermark === 'object' ? { ...prevConfig.watermark } : {}

  const nextWm = {
    url:
      patch.url !== undefined
        ? String(patch.url || '').trim() || null
        : String(prevWm.url || '').trim() || null,
    opacity:
      patch.opacity !== undefined
        ? normalizeWatermarkOpacity(patch.opacity)
        : normalizeWatermarkOpacity(prevWm.opacity),
    scale:
      patch.scale !== undefined
        ? normalizeWatermarkScale(patch.scale)
        : normalizeWatermarkScale(prevWm.scale),
  }

  await upsertDocumentTemplate('transcript', {
    config: {
      ...prevConfig,
      watermark: nextWm,
    },
  })

  return {
    url: nextWm.url,
    opacity: nextWm.opacity,
    scale: nextWm.scale,
  }
}

/** Set the institution's active certificate layout (server resolves institution_id). */
export const setActiveCertificateTemplate = async (layoutKey) => {
  const key = String(layoutKey || '').trim().toLowerCase()
  if (!key) throw new Error('INVALID_DOCUMENT_TYPE')
  const { data, error } = await supabase.rpc('set_active_certificate_template', {
    p_layout_key: key,
  })
  if (error) throw error
  clearDocumentTemplateCache('certificate')
  return data
}

const CERT_TEMPLATE_BUCKET = 'certificate-templates'
const MAX_CERT_TEMPLATE_BYTES = 10 * 1024 * 1024
const ALLOWED_CERT_TEMPLATE_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf',
])
const ALLOWED_BUILDER_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp'])

/** Short-lived signed URL for a private certificate-templates object (tenant RLS enforced). */
export const getCertificateTemplateSignedUrl = async (path, expiresIn = 3600) => {
  const clean = String(path || '').trim()
  if (!clean || clean.includes('..')) throw new Error('INVALID_STORAGE_PATH')
  if (clean.startsWith('http://') || clean.startsWith('https://') || clean.startsWith('blob:')) {
    return clean
  }
  const { data, error } = await supabase.storage
    .from(CERT_TEMPLATE_BUCKET)
    .createSignedUrl(clean, expiresIn)
  if (error) throw error
  return data?.signedUrl || null
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('READ_FAILED'))
    reader.readAsDataURL(blob)
  })
}

/** Reuse resolved template assets within the session (preview reopen / PDF). */
const _certTemplateDataUrlCache = new Map<string, string>()

/**
 * Download a private certificate-templates object via the authenticated Storage API
 * and return a data URL. Avoids browser CORS failures that break <img crossOrigin>
 * when using short-lived signed URLs during generate / PDF capture.
 */
export const downloadCertificateTemplateAsDataUrl = async (path): Promise<string> => {
  const clean = String(path || '').trim()
  if (!clean || clean.includes('..')) throw new Error('INVALID_STORAGE_PATH')
  if (clean.startsWith('data:')) return clean
  if (clean.startsWith('http://') || clean.startsWith('https://') || clean.startsWith('blob:')) {
    return clean
  }
  const hit = _certTemplateDataUrlCache.get(clean)
  if (hit) return hit
  const { data, error } = await supabase.storage.from(CERT_TEMPLATE_BUCKET).download(clean)
  if (error) throw error
  if (!data) throw new Error('DOWNLOAD_EMPTY')
  const dataUrl = String((await blobToDataUrl(data)) || '')
  if (dataUrl.startsWith('data:')) {
    _certTemplateDataUrlCache.set(clean, dataUrl)
  }
  return dataUrl
}

export type DocumentTemplateType = 'certificate' | 'transcript' | 'invoice'

/** Save logo/page builder design for certificate | transcript | invoice. */
export const saveDocumentLogoBuilder = async (
  documentType: DocumentTemplateType,
  design,
  activate = true,
) => {
  const type = String(documentType || '').trim().toLowerCase()
  if (!['certificate', 'transcript', 'invoice'].includes(type)) {
    throw new Error('INVALID_DOCUMENT_TYPE')
  }
  const { data, error } = await supabase.rpc('save_document_logo_builder', {
    p_document_type: type,
    p_design: design && typeof design === 'object' ? design : {},
    p_activate: activate !== false,
  })
  if (error) throw error
  clearDocumentTemplateCache(type)
  return data
}

/** Save logo/page builder design and activate it for the institution by default. */
export const saveCertificateLogoBuilder = async (design, activate = true) => {
  return saveDocumentLogoBuilder('certificate', design, activate)
}

/**
 * Save Upload Own generated/editable design under custom_upload.design.
 * Does not modify config.logo_builder (Page Builder stays independent).
 */
export const saveDocumentUploadBuilder = async (
  documentType: DocumentTemplateType,
  design,
  activate = true,
) => {
  const type = String(documentType || '').trim().toLowerCase()
  if (!['certificate', 'transcript', 'invoice'].includes(type)) {
    throw new Error('INVALID_DOCUMENT_TYPE')
  }
  const { data, error } = await supabase.rpc('save_document_upload_builder', {
    p_document_type: type,
    p_design: design && typeof design === 'object' ? design : {},
    p_activate: activate !== false,
  })
  if (error) throw error
  clearDocumentTemplateCache(type)
  return data
}

/**
 * Upload an image used inside certificate builders (patch, logo, replace).
 * Stored on public institution-assets so generate / preview / PDF never depend on
 * private signed URLs (which break under <img crossOrigin> without Storage CORS).
 */
export const uploadCertificateBuilderImage = async (file) => {
  const me = await getMyProfile()
  if (!me?.institution_id || me.role !== 'admin') throw new Error('FORBIDDEN')
  if (!file) throw new Error('MISSING_FILE')
  if (file.size > MAX_ASSET_BYTES) throw new Error('CERT_TEMPLATE_TOO_LARGE')
  const mime = String(file.type || '').toLowerCase()
  if (!ALLOWED_BUILDER_IMAGE_MIME.has(mime)) throw new Error('INVALID_CERT_TEMPLATE_TYPE')

  const publicUrl = await uploadInstitutionAsset(file, 'cert_builder')
  if (!publicUrl) throw new Error('UPLOAD_FAILED')
  // Persist durable public HTTPS URL in designs (same pattern as institution logo/seal)
  return { path: publicUrl, signedUrl: publicUrl }
}

async function rasterizePdfFirstPage(file) {
  const pdfjs = await import('pdfjs-dist')
  // Vite worker
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    'pdfjs-dist/build/pdf.worker.min.mjs',
    import.meta.url,
  ).toString()

  const data = new Uint8Array(await file.arrayBuffer())
  const pdf = await pdfjs.getDocument({ data }).promise
  const page = await pdf.getPage(1)
  const viewport = page.getViewport({ scale: 2 })
  const canvas = document.createElement('canvas')
  canvas.width = viewport.width
  canvas.height = viewport.height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('UPLOAD_FAILED')
  await page.render({ canvasContext: ctx, viewport }).promise
  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('UPLOAD_FAILED'))), 'image/png')
  })
  return blob
}

/** Reject spoofed Content-Type by checking file magic bytes. */
async function assertCertTemplateMagicBytes(file) {
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer())
  const isPdf = head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46
  const isPng = head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47
  const isJpeg = head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff
  const isWebp =
    head[0] === 0x52 &&
    head[1] === 0x49 &&
    head[2] === 0x46 &&
    head[3] === 0x46 &&
    head[8] === 0x57 &&
    head[9] === 0x45 &&
    head[10] === 0x42 &&
    head[11] === 0x50
  if (!isPdf && !isPng && !isJpeg && !isWebp) throw new Error('INVALID_CERT_TEMPLATE_TYPE')

  const mime = String(file.type || '').toLowerCase()
  if (mime === 'application/pdf' && !isPdf) throw new Error('INVALID_CERT_TEMPLATE_TYPE')
  if (mime === 'image/png' && !isPng) throw new Error('INVALID_CERT_TEMPLATE_TYPE')
  if ((mime === 'image/jpeg' || mime === 'image/jpg') && !isJpeg) {
    throw new Error('INVALID_CERT_TEMPLATE_TYPE')
  }
  if (mime === 'image/webp' && !isWebp) throw new Error('INVALID_CERT_TEMPLATE_TYPE')
}

/** Best-effort remove prior template objects after a successful replace. */
async function removeOrphanCertTemplatePaths(paths) {
  const unique = [...new Set((paths || []).map((p) => String(p || '').trim()).filter(Boolean))]
  if (!unique.length) return
  try {
    await supabase.storage.from(CERT_TEMPLATE_BUCKET).remove(unique)
  } catch {
    /* non-fatal — new upload already succeeded */
  }
}

/**
 * Upload institution-owned document template (PDF/image) to private storage.
 * Path is always prefixed with authenticated institution_id — never client-supplied.
 */
export const uploadOwnDocumentTemplate = async (
  documentType: DocumentTemplateType,
  file,
  activate = true,
) => {
  const type = String(documentType || 'certificate').trim().toLowerCase() as DocumentTemplateType
  if (!['certificate', 'transcript', 'invoice'].includes(type)) {
    throw new Error('INVALID_DOCUMENT_TYPE')
  }
  const me = await getMyProfile()
  if (!me?.institution_id || me.role !== 'admin') throw new Error('FORBIDDEN')
  if (!file) throw new Error('MISSING_FILE')
  if (file.size > MAX_CERT_TEMPLATE_BYTES) throw new Error('CERT_TEMPLATE_TOO_LARGE')

  let previousFieldLayout = null
  let orphanPaths = []
  try {
    const prevTpl = await getDocumentTemplate(type)
    const prevUpload = prevTpl?.config?.custom_upload
    previousFieldLayout = prevUpload?.field_layout || null
    if (prevUpload?.storage_path) orphanPaths.push(prevUpload.storage_path)
    if (prevUpload?.preview_path && prevUpload.preview_path !== prevUpload.storage_path) {
      orphanPaths.push(prevUpload.preview_path)
    }
  } catch {
    previousFieldLayout = null
  }

  const mime = String(file.type || '').toLowerCase()
  if (!ALLOWED_CERT_TEMPLATE_MIME.has(mime)) throw new Error('INVALID_CERT_TEMPLATE_TYPE')
  await assertCertTemplateMagicBytes(file)

  const extFromName = String(file.name || '').split('.').pop()?.toLowerCase() || ''
  const safeExt =
    mime === 'application/pdf'
      ? 'pdf'
      : ['png', 'jpg', 'jpeg', 'webp'].includes(extFromName)
        ? extFromName
        : mime === 'image/png'
          ? 'png'
          : mime === 'image/webp'
            ? 'webp'
            : 'jpg'

  const path = `${me.institution_id}/${type}-template-${crypto.randomUUID()}.${safeExt}`
  const { error: upErr } = await supabase.storage.from(CERT_TEMPLATE_BUCKET).upload(path, file, {
    upsert: false,
    contentType: mime,
  })
  if (upErr) throw upErr

  let previewPath = null
  let aspectRatio = null
  if (mime === 'application/pdf') {
    try {
      const previewBlob = await rasterizePdfFirstPage(file)
      previewPath = `${me.institution_id}/${type}-preview-${crypto.randomUUID()}.png`
      const { error: prevErr } = await supabase.storage
        .from(CERT_TEMPLATE_BUCKET)
        .upload(previewPath, previewBlob, {
          upsert: false,
          contentType: 'image/png',
        })
      if (prevErr) {
        previewPath = null
      } else {
        const previewUrl = URL.createObjectURL(previewBlob)
        try {
          aspectRatio = await new Promise((resolve) => {
            const img = new Image()
            img.onload = () =>
              resolve(
                img.naturalWidth > 0 && img.naturalHeight > 0
                  ? img.naturalWidth / img.naturalHeight
                  : null,
              )
            img.onerror = () => resolve(null)
            img.src = previewUrl
          })
        } finally {
          URL.revokeObjectURL(previewUrl)
        }
      }
    } catch {
      previewPath = null
    }
  } else {
    previewPath = path
    const objectUrl = URL.createObjectURL(file)
    try {
      aspectRatio = await new Promise((resolve) => {
        const img = new Image()
        img.onload = () =>
          resolve(
            img.naturalWidth > 0 && img.naturalHeight > 0
              ? img.naturalWidth / img.naturalHeight
              : null,
          )
        img.onerror = () => resolve(null)
        img.src = objectUrl
      })
    } finally {
      URL.revokeObjectURL(objectUrl)
    }
  }

  const { data, error } = await supabase.rpc('save_document_custom_upload', {
    p_document_type: type,
    p_storage_path: path,
    p_file_name: String(file.name || `${type}-template`).slice(0, 180),
    p_mime_type: mime,
    p_preview_path: previewPath,
    p_activate: Boolean(activate),
  })
  if (error) {
    // Roll back the just-uploaded objects if DB registration failed
    await removeOrphanCertTemplatePaths([path, previewPath].filter(Boolean))
    throw error
  }
  clearDocumentTemplateCache(type)

  // Drop superseded files only after the new paths are registered
  await removeOrphanCertTemplatePaths(
    orphanPaths.filter((p) => p !== path && p !== previewPath),
  )

  if (data?.config?.custom_upload) {
    const nextConfig = {
      ...(data.config || {}),
      custom_upload: {
        ...data.config.custom_upload,
        aspect_ratio: aspectRatio,
        field_layout:
          previousFieldLayout ||
          data.config.custom_upload.field_layout ||
          createDefaultUploadFieldLayout(aspectRatio, type),
        // New artwork — paper text layers and prior Generate design must be re-scanned
        paper_layers: [],
        design: null,
      },
    }
    const { data: updated, error: cfgErr } = await supabase
      .from('document_templates')
      .update({ config: nextConfig, updated_at: new Date().toISOString() })
      .eq('institution_id', me.institution_id)
      .eq('document_type', type)
      .select('*')
      .maybeSingle()
    if (!cfgErr && updated) return updated
  }

  return data
}

export const uploadOwnCertificateTemplate = async (file, activate = true) =>
  uploadOwnDocumentTemplate('certificate', file, activate)

/** Save matched field positions and/or editable paper text layers on uploaded template. */
export const saveCustomUploadFieldLayout = async (
  fieldLayout,
  documentType: DocumentTemplateType = 'certificate',
  paperLayers = undefined,
) => {
  const type = String(documentType || 'certificate').trim().toLowerCase() as DocumentTemplateType
  if (!['certificate', 'transcript', 'invoice'].includes(type)) {
    throw new Error('INVALID_DOCUMENT_TYPE')
  }
  const me = await getMyProfile()
  if (!me?.institution_id || me.role !== 'admin') throw new Error('FORBIDDEN')
  const tpl = await getDocumentTemplate(type)
  const upload = tpl?.config?.custom_upload
  if (!upload?.storage_path) throw new Error('CERT_TEMPLATE_NOT_FOUND')

  const nextConfig = {
    ...(tpl.config || {}),
    custom_upload: {
      ...upload,
      ...(fieldLayout !== undefined ? { field_layout: fieldLayout } : {}),
      ...(paperLayers !== undefined ? { paper_layers: paperLayers } : {}),
    },
  }
  const { data, error } = await supabase
    .from('document_templates')
    .update({
      config: nextConfig,
      layout_key: 'custom_upload',
      updated_at: new Date().toISOString(),
    })
    .eq('institution_id', me.institution_id)
    .eq('document_type', type)
    .select('*')
    .maybeSingle()
  if (error) throw error
  return data
}

export const saveCustomUploadPaperLayers = async (
  paperLayers,
  documentType: DocumentTemplateType = 'certificate',
) => {
  return saveCustomUploadFieldLayout(undefined, documentType, paperLayers)
}

/** Register an already-uploaded custom template path (admin RPC; validates tenant path). */
export const saveCertificateCustomUpload = async ({
  storagePath,
  fileName,
  mimeType,
  previewPath = null,
  activate = true,
}) => {
  const { data, error } = await supabase.rpc('save_certificate_custom_upload', {
    p_storage_path: storagePath,
    p_file_name: fileName,
    p_mime_type: mimeType,
    p_preview_path: previewPath,
    p_activate: Boolean(activate),
  })
  if (error) throw error
  clearDocumentTemplateCache('certificate')
  return data
}

/** Set the institution's active transcript layout (server resolves institution_id). */
export const setActiveTranscriptTemplate = async (layoutKey) => {
  const key = String(layoutKey || '').trim().toLowerCase()
  if (!key) throw new Error('INVALID_DOCUMENT_TYPE')
  const { data, error } = await supabase.rpc('set_active_transcript_template', {
    p_layout_key: key,
  })
  if (error) throw error
  clearDocumentTemplateCache('transcript')
  return data
}

/** Set the institution's active invoice layout (server resolves institution_id). */
export const setActiveInvoiceTemplate = async (layoutKey) => {
  const key = String(layoutKey || '').trim().toLowerCase()
  if (!key) throw new Error('INVALID_DOCUMENT_TYPE')
  const { data, error } = await supabase.rpc('set_active_invoice_template', {
    p_layout_key: key,
  })
  if (error) throw error
  clearDocumentTemplateCache('invoice')
  return data
}

const normalizeDiplomaIds = (data) => {
  if (Array.isArray(data?.diploma_ids)) {
    return [...new Set(data.diploma_ids.filter((id) => id && id !== 'none'))]
  }
  if (data?.diploma_id !== undefined) {
    const diplomaId = data.diploma_id && data.diploma_id !== 'none' ? data.diploma_id : null
    return diplomaId ? [diplomaId] : []
  }
  return null
}

const nextDiplomaCourseSort = async (diplomaId) => {
  const { data: maxRow } = await supabase
    .from('diploma_courses')
    .select('sort_order')
    .eq('diploma_id', diplomaId)
    .order('sort_order', { ascending: false })
    .limit(1)
    .maybeSingle()
  return Number(maxRow?.sort_order || 0) + 1
}

export const syncCourseDiplomas = async (courseId, diplomaIds) => {
  const me = await getMyProfile()
  const wanted = [...new Set((diplomaIds || []).filter(Boolean))]
  const { data: existing, error: existingError } = await supabase
    .from('diploma_courses')
    .select('id, diploma_id')
    .eq('course_id', courseId)
  if (existingError) throw existingError

  const existingIds = new Set((existing || []).map((r) => r.diploma_id))
  const toAdd = wanted.filter((id) => !existingIds.has(id))
  const toRemove = (existing || []).filter((r) => !wanted.includes(r.diploma_id))

  for (const diplomaId of toAdd) {
    const sortOrder = await nextDiplomaCourseSort(diplomaId)
    const { error } = await supabase.from('diploma_courses').insert({
      institution_id: me.institution_id,
      diploma_id: diplomaId,
      course_id: courseId,
      sort_order: sortOrder,
    })
    if (error) throw error
  }

  if (toRemove.length > 0) {
    const { error } = await supabase
      .from('diploma_courses')
      .delete()
      .in('id', toRemove.map((r) => r.id))
    if (error) throw error
  }

  return wanted
}

export const getDiplomaCourses = async () => {
  const { data, error } = await supabase
    .from('diploma_courses')
    .select('*')
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true })
  if (error) throw error
  return data || []
}

export const assignCourseToDiploma = async (diplomaId, courseId, semesterId = null) => {
  const me = await getMyProfile()
  const sortOrder = await nextDiplomaCourseSort(diplomaId)
  const { data: row, error } = await supabase
    .from('diploma_courses')
    .insert({
      institution_id: me.institution_id,
      diploma_id: diplomaId,
      course_id: courseId,
      sort_order: sortOrder,
      semester_id: semesterId || null,
    })
    .select()
    .single()
  if (error) throw error
  return row
}

export const removeCourseFromDiploma = async (diplomaId, courseId) => {
  const { error } = await supabase
    .from('diploma_courses')
    .delete()
    .eq('diploma_id', diplomaId)
    .eq('course_id', courseId)
  if (error) throw error
  return true
}

export const getDiplomaSemesters = async () => {
  const { data, error } = await supabase
    .from('diploma_semesters')
    .select('*')
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true })
  if (error) throw error
  return data || []
}

export const createDiplomaSemester = async (diplomaId, name) => {
  const me = await getMyProfile()
  const label = String(name || '').trim()
  if (!diplomaId || !label) throw new Error('INVALID_INPUT')
  const { data: maxRow } = await supabase
    .from('diploma_semesters')
    .select('sort_order')
    .eq('diploma_id', diplomaId)
    .order('sort_order', { ascending: false })
    .limit(1)
    .maybeSingle()
  const sortOrder = Number(maxRow?.sort_order || 0) + 1
  const { data: row, error } = await supabase
    .from('diploma_semesters')
    .insert({
      institution_id: me.institution_id,
      diploma_id: diplomaId,
      name: label,
      sort_order: sortOrder,
    })
    .select()
    .single()
  if (error) throw error
  return row
}

export const updateDiplomaSemester = async (id, data) => {
  const updates = {}
  if (data.name !== undefined) updates.name = String(data.name || '').trim()
  if (data.sort_order !== undefined) updates.sort_order = Number(data.sort_order) || 1
  const { data: row, error } = await supabase
    .from('diploma_semesters')
    .update(updates)
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  return row
}

export const deleteDiplomaSemester = async (id) => {
  const { error } = await supabase.from('diploma_semesters').delete().eq('id', id)
  if (error) throw error
  return true
}

export const setDiplomaCourseSemester = async (diplomaId, courseId, semesterId) => {
  const { data: row, error } = await supabase
    .from('diploma_courses')
    .update({ semester_id: semesterId || null })
    .eq('diploma_id', diplomaId)
    .eq('course_id', courseId)
    .select()
    .single()
  if (error) throw error
  return row
}

// --- Courses ---
export const getCourses = async () => {
  const { data, error } = await supabase
    .from('courses')
    .select('*')
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true })
  if (error) throw error
  return data || []
}

export const createCourse = async (data) => {
  const me = await getMyProfile()
  const diplomaIds = normalizeDiplomaIds(data) || []
  const primaryDiplomaId = diplomaIds[0] || null

  const creditsRaw = data.credits !== undefined && data.credits !== null && data.credits !== ''
    ? Number(data.credits)
    : 3
  const credits = Number.isFinite(creditsRaw) && creditsRaw > 0 ? creditsRaw : 3

  const { data: row, error } = await supabase
    .from('courses')
    .insert({
      institution_id: me.institution_id,
      name: data.name,
      code: data.code,
      type: data.type || 'regular',
      diploma_id: primaryDiplomaId,
      sort_order: 0,
      credits,
      ...(data.course_project !== undefined
        ? { course_project: data.course_project || null }
        : {}),
    })
    .select()
    .single()
  if (error) throw error

  if (diplomaIds.length) {
    await syncCourseDiplomas(row.id, diplomaIds)
    if (data.semester_id && primaryDiplomaId) {
      await setDiplomaCourseSemester(primaryDiplomaId, row.id, data.semester_id)
    }
  }
  return row
}

export const updateCourse = async (id, data) => {
  const updates: any = {}
  if (data.name !== undefined) updates.name = data.name
  if (data.code !== undefined) updates.code = data.code
  if (data.type !== undefined) updates.type = data.type
  if (data.sort_order !== undefined) updates.sort_order = Number(data.sort_order) || 0
  if (data.credits !== undefined) {
    const n = Number(data.credits)
    updates.credits = Number.isFinite(n) && n > 0 ? n : 3
  }
  if (data.course_project !== undefined) updates.course_project = data.course_project || null

  // diploma_ids replaces membership; diploma_id on edit is ignored so the
  // original course form cannot pull a shared course off other diplomas.
  if (Array.isArray(data?.diploma_ids)) {
    const diplomaIds = normalizeDiplomaIds(data) || []
    updates.diploma_id = diplomaIds[0] || null
    if (!diplomaIds.length) updates.sort_order = 0
    const { data: row, error } = await supabase.from('courses').update(updates).eq('id', id).select().single()
    if (error) throw error
    await syncCourseDiplomas(id, diplomaIds)
    if (diplomaIds[0]) {
      await setDiplomaCourseSemester(diplomaIds[0], id, data.semester_id || null)
    }
    return row
  }

  const { data: row, error } = await supabase.from('courses').update(updates).eq('id', id).select().single()
  if (error) throw error
  return row
}

export const deleteCourse = async (id) => {
  const { error } = await supabase.from('courses').delete().eq('id', id)
  if (error) throw error
  return true
}

/** Persist diploma course order (1-based via RPC). */
export const reorderDiplomaCourses = async (diplomaId, courseIds) => {
  const ids = (Array.isArray(courseIds) ? courseIds : []).map(String).filter(Boolean)
  if (!diplomaId || ids.length === 0) throw new Error('INVALID_COURSE_LIST')
  const { data, error } = await supabase.rpc('reorder_diploma_courses', {
    p_diploma_id: diplomaId,
    p_course_ids: ids,
  })
  if (error) throw error
  return data
}

// --- Diplomas ---
export const getDiplomas = async () => {
  const { data, error } = await supabase.from('diplomas').select('*').order('created_at', { ascending: false })
  if (error) throw error
  return data || []
}

export const createDiploma = async (data) => {
  const me = await getMyProfile()
  const { data: row, error } = await supabase
    .from('diplomas')
    .insert({
      institution_id: me.institution_id,
      name: data.name,
      description: data.description || null,
      transcript_narrative_text:
        data.transcript_narrative_text === undefined
          ? null
          : String(data.transcript_narrative_text || '').trim() || null,
    })
    .select()
    .single()
  if (error) throw error
  return row
}

export const updateDiploma = async (id, data) => {
  const updates: any = {}
  if (data.name !== undefined) updates.name = data.name
  if (data.description !== undefined) updates.description = data.description
  if (data.transcript_narrative_text !== undefined) {
    updates.transcript_narrative_text = String(data.transcript_narrative_text || '').trim() || null
  }
  const { data: row, error } = await supabase
    .from('diplomas')
    .update(updates)
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  return row
}

export const deleteDiploma = async (id) => {
  const { error } = await supabase.from('diplomas').delete().eq('id', id)
  if (error) throw error
  return true
}

// --- Classes ---
export const getClasses = async () => {
  const withInstructor = await supabase
    .from('classes')
    .select('*, instructor:profiles!classes_instructor_id_fkey(id, full_name, email)')
    .order('created_at', { ascending: false })
  if (!withInstructor.error) {
    return (withInstructor.data || []).map(mapClass)
  }
  const { data, error } = await supabase
    .from('classes')
    .select('*')
    .order('created_at', { ascending: false })
  if (error) throw error
  return (data || []).map(mapClass)
}

export const getActiveClasses = async () => {
  const all = await getClasses()
  return all.filter((c) => c.is_active)
}

export const createClass = async (data) => {
  const me = await getMyProfile()
  const payload = { ...classPayloadFromUi(data), institution_id: me.institution_id }
  const CLASS_SELECT =
    '*, instructor:profiles!classes_instructor_id_fkey(id, full_name, email)'

  const { data: row, error } = await supabase.from('classes').insert(payload).select(CLASS_SELECT).single()
  if (error) throw error
  return mapClass(row)
}

export const updateClass = async (id, data) => {
  const updates: any = {}
  if (data.name !== undefined) updates.name = data.name
  if (data.instructor_id !== undefined) {
    updates.instructor_id =
      data.instructor_id && data.instructor_id !== 'none' ? data.instructor_id : null
  }
  if (data.start_date !== undefined) updates.start_month = data.start_date
  if (data.start_month !== undefined) updates.start_month = data.start_month
  if (data.end_date !== undefined) updates.end_month = data.end_date
  if (data.end_month !== undefined) updates.end_month = data.end_month
  if (data.duration_months !== undefined) updates.duration = String(data.duration_months)
  if (data.duration !== undefined) updates.duration = String(data.duration)
  if (data.fee !== undefined) updates.total_fee = Number(data.fee)
  if (data.total_fee !== undefined) updates.total_fee = Number(data.total_fee)
  if (data.is_active !== undefined) updates.status = data.is_active ? 'active' : 'inactive'
  if (data.status !== undefined) updates.status = data.status
  if (data.commission_rate !== undefined) updates.commission_rate = Number(data.commission_rate)
  if (data.settlement_model !== undefined) {
    updates.settlement_model =
      data.settlement_model === 'fixed_fee' ? 'fixed_fee' : 'commission'
  }
  if (data.instructor_fixed_fee !== undefined) {
    updates.instructor_fixed_fee = Math.max(0, Number(data.instructor_fixed_fee) || 0)
  }
  if (data.program_type !== undefined) updates.program_type = data.program_type
  if (data.course_id !== undefined) {
    updates.course_id = data.course_id && data.course_id !== 'none' ? data.course_id : null
  }
  if (data.diploma_id !== undefined) {
    updates.diploma_id = data.diploma_id && data.diploma_id !== 'none' ? data.diploma_id : null
  }
  if (data.transcript_narrative_text !== undefined) {
    updates.transcript_narrative_text = String(data.transcript_narrative_text || '').trim() || null
  }
  if (data.is_pinned !== undefined) updates.is_pinned = Boolean(data.is_pinned)
  // Keep fee at 0 when switching back to commission
  if (updates.settlement_model === 'commission' && data.instructor_fixed_fee === undefined) {
    updates.instructor_fixed_fee = 0
  }

  const { data: row, error } = await supabase
    .from('classes')
    .update(updates)
    .eq('id', id)
    .select('*, instructor:profiles!classes_instructor_id_fkey(id, full_name, email)')
    .single()
  if (error) throw error
  return mapClass(row)
}

export const previewClassInstructorChange = async (classId, newInstructorId) => {
  const { data, error } = await supabase.rpc('preview_class_instructor_change', {
    p_class_id: classId,
    p_new_instructor: newInstructorId,
  })
  if (error) throw error
  return data
}

/** Admin-only: change the instructor and settle earnings in one transaction. */
export const changeClassInstructor = async (classId, args) => {
  const toDate = (month) => (month && month !== 'all' ? `${month}-01` : null)
  const { error } = await supabase.rpc('change_class_instructor', {
    p_class_id: classId,
    p_new_instructor: args.instructorId,
    p_keep_mode: args.keepMode,
    p_keep_until: toDate(args.keepUntil),
    p_keep_amount: args.keepMode === 'amount' ? Number(args.keepAmount || 0) : null,
    p_new_from: toDate(args.newFrom),
    p_bonus: Number(args.bonus || 0),
    p_settlement_model: args.settlementModel,
    p_fixed_fee: Number(args.fixedFee || 0),
  })
  if (error) throw error
}

/** Server decides: removes an empty class, archives one that has money records. */
export const deleteClass = async (id, { confirmName, instructorKeeps = null }) => {
  const { data, error } = await supabase.rpc('delete_class', {
    p_class_id: id,
    p_confirm_name: confirmName,
    p_instructor_keeps: instructorKeeps,
  })
  if (error) throw error
  return data
}

export const getClassEarningsTotal = async (classId) => {
  const { data, error } = await supabase
    .from('instructor_settlements')
    .select('amount')
    .eq('class_id', classId)
  if (error) throw error
  return (data || []).reduce((sum, row) => sum + Number(row.amount || 0), 0)
}

export const getClassCourses = async () => {
  const { data, error } = await supabase.from('class_courses').select('*').order('created_at', { ascending: true })
  if (error) throw error
  return data || []
}

export const addClassCourse = async (classId, courseId) => {
  const me = await getMyProfile()
  const { data: row, error } = await supabase
    .from('class_courses')
    .insert({
      institution_id: me.institution_id,
      class_id: classId,
      course_id: courseId,
    })
    .select()
    .single()
  if (error) throw error
  return row
}

export const removeClassCourse = async (id) => {
  const { error } = await supabase.from('class_courses').delete().eq('id', id)
  if (error) throw error
  return true
}

// --- Enrollments ---
export const getEnrollments = async () => {
  const data = await fetchAllPaged(() =>
    supabase
      .from('enrollments')
      .select('*')
      .order('enrolled_at', { ascending: false })
      .order('id', { ascending: false }),
  )
  return data.map(mapEnrollment)
}

/**
 * Class roster + exam results for grading dialogs.
 * Avoids waiting on the global 4k-row results cache and missing students.
 */
export const getClassGradingContext = async (classId, examId) => {
  if (!classId) return { students: [], results: [], enrollments: [] }

  const [enrollmentRows, results] = await Promise.all([
    fetchAllPaged(() =>
      supabase
        .from('enrollments')
        .select(
          'id, student_id, class_id, status, institution_id, enrolled_at, discount_amount, student:profiles!enrollments_student_id_fkey(*)',
        )
        .eq('class_id', classId)
        .order('enrolled_at', { ascending: false })
        .order('id', { ascending: false }),
    ),
    examId ? getResultsForExam(examId) : Promise.resolve([]),
  ])

  const enrollments = (enrollmentRows || [])
    .filter((e) => e.status === 'active' || !e.status)
    .map((e) => mapEnrollment(e))

  const byId = new Map()
  for (const row of enrollmentRows || []) {
    if (row.status && row.status !== 'active') continue
    const student = mapStudent(row.student)
    if (student?.id) byId.set(student.id, student)
  }

  const missingIds = (results || [])
    .map((r) => r?.student_id)
    .filter((id) => id && !byId.has(id))
  if (missingIds.length) {
    const unique = [...new Set(missingIds)]
    const { data: profiles, error } = await supabase.from('profiles').select('*').in('id', unique)
    if (error) throw error
    for (const p of profiles || []) {
      const student = mapStudent(p)
      if (student?.id) byId.set(student.id, student)
    }
  }

  return {
    students: Array.from(byId.values()).sort((a, b) =>
      String(a.name || '').localeCompare(String(b.name || '')),
    ),
    results: results || [],
    enrollments,
  }
}

export const createEnrollment = async (data) => {
  // Re-activate soft-removed enrollment for same student+class (never duplicate / never wipe grades).
  const { data: existing, error: existingErr } = await supabase
    .from('enrollments')
    .select('*')
    .eq('student_id', data.student_id)
    .eq('class_id', data.class_id)
    .maybeSingle()
  if (existingErr) throw existingErr
  if (existing) {
    if (existing.status === 'active' && data.discount_amount === undefined) {
      return mapEnrollment(existing)
    }
    const updates: Record<string, unknown> = { status: 'active' }
    if (data.discount_amount !== undefined) {
      updates.discount_amount = Number(data.discount_amount)
    }
    const { data: revived, error: reviveErr } = await supabase
      .from('enrollments')
      .update(updates)
      .eq('id', existing.id)
      .select()
      .single()
    if (reviveErr) throw reviveErr
    return mapEnrollment(revived)
  }

  const me = await getMyProfile()
  const { data: row, error } = await supabase
    .from('enrollments')
    .insert({
      institution_id: me.institution_id,
      student_id: data.student_id,
      class_id: data.class_id,
      discount_amount: Number(data.discount_amount ?? 0),
      status: 'active',
    })
    .select()
    .single()
  if (error) throw error
  return mapEnrollment(row)
}

export const updateEnrollment = async (id, data) => {
  const updates: any = {}
  if (data.class_id) updates.class_id = data.class_id
  if (data.student_id) updates.student_id = data.student_id
  if (data.discount_amount !== undefined) updates.discount_amount = Number(data.discount_amount)
  if (data.status === 'active' || data.status === 'inactive') updates.status = data.status
  const { data: row, error } = await supabase.from('enrollments').update(updates).eq('id', id).select().single()
  if (error) throw error
  return mapEnrollment(row)
}

/** Soft-remove from roster. Keeps enrollment row, exam_results, and gradebook. */
export const deleteEnrollment = async (id) => {
  const { data, error } = await supabase.rpc('deactivate_enrollment', {
    p_enrollment_id: id,
  })
  if (error) {
    // Fallback: direct status update (same safety — never hard-delete).
    const { data: row, error: updErr } = await supabase
      .from('enrollments')
      .update({ status: 'inactive' })
      .eq('id', id)
      .select()
      .single()
    if (updErr) throw error
    return mapEnrollment(row)
  }
  return mapEnrollment(data)
}

// --- Payments ---
export const getPayments = async () => {
  // Must page past Supabase's ~1000-row cap. If enrollments are truncated,
  // mapPayment loses student_id and Finance shows Reg. Fee as Pending even
  // when a completed registration payment exists in the DB.
  const [payments, enrollments] = await Promise.all([
    fetchAllPaged(() =>
      supabase
        .from('payments')
        .select('*')
        .order('paid_at', { ascending: false })
        .order('id', { ascending: false }),
    ),
    fetchAllPaged(() =>
      supabase
        .from('enrollments')
        .select('id, student_id, class_id')
        .order('id', { ascending: true }),
    ),
  ])
  const byId = Object.fromEntries((enrollments || []).map((e) => [e.id, e]))
  return (payments || []).map((p) => mapPayment(p, byId))
}

/** Completed registration-fee payment for this student (DB SSOT; fee amount 0 = cleared). */
export const studentHasPaidRegistrationFee = async (studentId) => {
  if (!studentId) return false
  const { data, error } = await supabase.rpc('student_has_cleared_registration_fee', {
    p_student_id: studentId,
  })
  if (error) throw error
  return Boolean(data)
}

async function assertRegistrationFeePaidIfRequired({
  institutionId,
  studentId,
  isRegistration,
}) {
  if (isRegistration || !institutionId || !studentId) return

  const { data: inst, error: instErr } = await supabase
    .from('institutions')
    .select('registration_fee_amount')
    .eq('id', institutionId)
    .maybeSingle()
  if (instErr) throw instErr

  const fee = Number(inst?.registration_fee_amount ?? 0)
  if (!Number.isFinite(fee) || fee <= 0) return

  const paid = await studentHasPaidRegistrationFee(studentId)
  if (!paid) throw new Error('REGISTRATION_FEE_REQUIRED')
}

export const createPayment = async (data) => {
  const me = await getMyProfile()
  let enrollmentId = data.enrollment_id
  let studentId = data.student_id
  if (!enrollmentId && data.student_id && data.class_id) {
    const { data: enr } = await supabase
      .from('enrollments')
      .select('id')
      .eq('student_id', data.student_id)
      .eq('class_id', data.class_id)
      .maybeSingle()
    enrollmentId = enr?.id
  }
  if (!enrollmentId) throw new Error('Enrollment required — select student and class')

  if (!studentId) {
    const { data: enr } = await supabase
      .from('enrollments')
      .select('student_id')
      .eq('id', enrollmentId)
      .maybeSingle()
    studentId = enr?.student_id
  }

  const method = ['cash', 'bank', 'other'].includes(data.method) ? data.method : 'cash'
  const isRegistration = Boolean(data.is_registration_fee)
  const status = ['pending', 'completed', 'failed'].includes(data.status) ? data.status : 'completed'

  const monthKey = String(data.month_paid || '').trim().slice(0, 7)
  const extraNote = String(data.notes || data.note || '').trim()
  let note: string | null = null
  if (isRegistration) {
    note = extraNote || 'Registration Fee'
  } else if (/^\d{4}-\d{2}$/.test(monthKey)) {
    const cleaned = extraNote.replace(/^\d{4}-\d{2}\s*[—\-–]?\s*/, '')
    note = cleaned && cleaned !== monthKey ? `${monthKey} — ${cleaned}` : monthKey
  } else {
    note = extraNote || null
  }

  const amount = Number(data.amount)
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('INVALID_AMOUNT')

  await assertRegistrationFeePaidIfRequired({
    institutionId: me.institution_id,
    studentId,
    isRegistration,
  })

  const { data: row, error } = await supabase
    .from('payments')
    .insert({
      institution_id: me.institution_id,
      enrollment_id: enrollmentId,
      amount,
      method,
      note,
      status,
      is_registration_fee: isRegistration,
      recorded_by: me.id,
      paid_at: data.payment_date || data.paid_at || new Date().toISOString(),
    })
    .select()
    .single()
  if (error) {
    const msg = String(error.message || '')
    if (/REGISTRATION_FEE_REQUIRED/i.test(msg)) throw new Error('REGISTRATION_FEE_REQUIRED')
    if (/PAYMENT_EXCEEDS_MONTHLY_DUE/i.test(msg)) throw new Error('PAYMENT_EXCEEDS_MONTHLY_DUE')
    if (/PAYMENT_EXCEEDS_BALANCE/i.test(msg)) throw new Error('PAYMENT_EXCEEDS_BALANCE')
    if (/REGISTRATION_FEE_DISABLED/i.test(msg)) throw new Error('REGISTRATION_FEE_DISABLED')
    throw error
  }

  await writeTenantAuditLog('payment.created', 'payment', row.id, {
    enrollment_id: enrollmentId,
    amount,
    method,
    status,
    is_registration_fee: isRegistration,
  })

  return mapPayment(row, { [enrollmentId]: { student_id: data.student_id, class_id: data.class_id } })
}

/**
 * Record a whole-class tuition payment as one row per billing month.
 * A single insert statement, so either every month is saved or none is.
 */
export const createFullClassPayments = async (data) => {
  const me = await getMyProfile()
  const { data: enr, error: enrErr } = await supabase
    .from('enrollments')
    .select('id')
    .eq('student_id', data.student_id)
    .eq('class_id', data.class_id)
    .maybeSingle()
  if (enrErr) throw enrErr
  if (!enr?.id) throw new Error('Enrollment required — select student and class')

  const installments = (data.installments || []).filter(
    (i) => /^\d{4}-\d{2}$/.test(i.month) && Number(i.amount) > 0,
  )
  if (!installments.length) throw new Error('INVALID_AMOUNT')

  await assertRegistrationFeePaidIfRequired({
    institutionId: me.institution_id,
    studentId: data.student_id,
    isRegistration: false,
  })

  const method = ['cash', 'bank', 'other'].includes(data.method) ? data.method : 'cash'
  const status = data.status === 'pending' ? 'pending' : 'completed'
  const paidAt = data.payment_date || new Date().toISOString()
  const extra = String(data.notes || '').trim()

  const { data: rows, error } = await supabase
    .from('payments')
    .insert(
      installments.map((i) => ({
        institution_id: me.institution_id,
        enrollment_id: enr.id,
        amount: Number(i.amount),
        method,
        status,
        note: extra ? `${i.month} — ${extra}` : i.month,
        is_registration_fee: false,
        recorded_by: me.id,
        paid_at: paidAt,
      })),
    )
    .select()
  if (error) {
    const msg = String(error.message || '')
    if (/PAYMENT_EXCEEDS_MONTHLY_DUE/i.test(msg)) throw new Error('PAYMENT_EXCEEDS_MONTHLY_DUE')
    if (/PAYMENT_EXCEEDS_BALANCE/i.test(msg)) throw new Error('PAYMENT_EXCEEDS_BALANCE')
    if (/REGISTRATION_FEE_REQUIRED/i.test(msg)) throw new Error('REGISTRATION_FEE_REQUIRED')
    throw error
  }

  await writeTenantAuditLog('payment.created', 'payment', rows?.[0]?.id, {
    enrollment_id: enr.id,
    full_class: true,
    months: installments.map((i) => i.month),
    amount: installments.reduce((sum, i) => sum + Number(i.amount), 0),
    method,
    status,
  })

  return rows
}

export const updatePayment = async (id, data) => {
  const updates: any = {}
  if (data.amount !== undefined) updates.amount = Number(data.amount)
  if (data.method) updates.method = data.method
  if (data.status !== undefined) updates.status = data.status
  if (data.is_registration_fee !== undefined) {
    updates.is_registration_fee = Boolean(data.is_registration_fee)
  }
  if (data.payment_date || data.paid_at) {
    updates.paid_at = data.payment_date || data.paid_at
  }

  const isRegistration = data.is_registration_fee === true
  const monthKey = String(data.month_paid || '').trim().slice(0, 7)
  const extraNote = String(data.notes ?? data.note ?? '').trim()
  if (data.note !== undefined || data.notes !== undefined || data.month_paid !== undefined) {
    if (isRegistration || data.is_registration_fee === true) {
      updates.note = extraNote || 'Registration Fee'
    } else if (/^\d{4}-\d{2}$/.test(monthKey)) {
      const cleaned = extraNote.replace(/^\d{4}-\d{2}\s*[—\-–]?\s*/, '')
      updates.note = cleaned && cleaned !== monthKey ? `${monthKey} — ${cleaned}` : monthKey
    } else if (data.note !== undefined) {
      updates.note = data.note
    } else if (data.notes !== undefined) {
      updates.note = data.notes
    }
  }

  const { data: row, error } = await supabase.from('payments').update(updates).eq('id', id).select().single()
  if (error) {
    const msg = String(error.message || '')
    if (/PAYMENT_EXCEEDS_MONTHLY_DUE/i.test(msg)) throw new Error('PAYMENT_EXCEEDS_MONTHLY_DUE')
    if (/PAYMENT_EXCEEDS_BALANCE/i.test(msg)) throw new Error('PAYMENT_EXCEEDS_BALANCE')
    if (/REGISTRATION_FEE_DISABLED/i.test(msg)) throw new Error('REGISTRATION_FEE_DISABLED')
    throw error
  }
  return mapPayment(row)
}

export const deletePayment = async (id) => {
  const { error } = await supabase.from('payments').delete().eq('id', id)
  if (error) throw error
  return true
}

/** Tenant student WaafiPay is disabled — institutions use manual Finance payments. */
export const chargeWaafiPay = async (_args?: { enrollment_id?: string; amount?: number; phone?: string }) => {
  throw new Error('WAAFIPAY_TENANT_DISABLED')
}

/**
 * Institution admin: renew a platform plan via WaafiPay.
 * Secrets live only on the edge function / platform_runtime_secrets (sandbox by default).
 */
export async function purchasePlatformPlanViaWaafiPay({
  plan_id,
  billing_cycle = 'monthly',
  phone,
  payer_name,
}: {
  plan_id: string
  billing_cycle?: 'monthly' | 'yearly'
  phone: string
  payer_name: string
}) {
  const {
    data: { session },
  } = await supabase.auth.getSession()
  if (!session?.access_token) throw new Error('Unauthorized')

  const { data: result, error } = await supabase.functions.invoke('waafipay-charge', {
    headers: { Authorization: `Bearer ${session.access_token}` },
    body: { plan_id, billing_cycle, phone, payer_name },
  })

  let payload = result
  if (error) {
    try {
      const ctx = (error as any).context
      if (ctx && typeof ctx.json === 'function') {
        payload = await ctx.json()
      } else if (ctx && typeof ctx.text === 'function') {
        const text = await ctx.text()
        payload = text ? JSON.parse(text) : null
      }
    } catch {
      /* keep original */
    }
  }

  if (payload?.ok) return payload

  const code = payload?.error || (error as any)?.message || 'PAYMENT_FAILED'
  const msg = payload?.message || String(code)
  const err = new Error(typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? `${code}: ${msg}` : msg)
  ;(err as any).code = code
  ;(err as any).payload = payload
  throw err
}

/**
 * Guest pay-first: buy a plan before creating an institution.
 * Returns claim_token for /create-institution?purchase=
 */
export async function purchasePlatformPlanPublic({
  plan_id,
  billing_cycle = 'monthly',
  phone,
  payer_name,
}: {
  plan_id: string
  billing_cycle?: 'monthly' | 'yearly'
  phone: string
  payer_name: string
}) {
  const { data: result, error } = await supabase.functions.invoke('waafipay-charge', {
    body: { public_purchase: true, plan_id, billing_cycle, phone, payer_name },
  })

  let payload = result
  if (error) {
    try {
      const ctx = (error as any).context
      if (ctx && typeof ctx.json === 'function') {
        payload = await ctx.json()
      } else if (ctx && typeof ctx.text === 'function') {
        const text = await ctx.text()
        payload = text ? JSON.parse(text) : null
      }
    } catch {
      /* keep */
    }
  }

  if (payload?.ok && payload?.claim_token) return payload

  const code = payload?.error || (error as any)?.message || 'PAYMENT_FAILED'
  const msg = payload?.message || String(code)
  const err = new Error(typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? `${code}: ${msg}` : msg)
  ;(err as any).code = code
  ;(err as any).payload = payload
  throw err
}

/** Validate an unclaimed prepaid plan purchase (for create-institution gate). */
export async function peekPlanPurchase(claimToken: string) {
  const { data, error } = await supabase.rpc('peek_plan_purchase', {
    p_token: claimToken,
  })
  if (error) throw error
  return data
}

/** Public/authenticated payment invoice lookup by receipt or claim token. */
export async function getPlatformPaymentReceipt(token: string) {
  const { data, error } = await supabase.rpc('get_platform_payment_receipt', {
    p_token: token,
  })
  if (error) throw error
  return data
}

/** Active platform plans (public RLS). */
export async function listActivePlatformPlans() {
  const { data, error } = await supabase
    .from('platform_plans')
    .select(
      'id, name, slug, description, price_monthly, price_yearly, max_students, features, entitlements, is_active, sort_order',
    )
    .eq('is_active', true)
    .order('sort_order', { ascending: true })
  if (error) throw error
  return data || []
}

/** Current institution subscription (tenant member RLS). */
export async function getMyTenantSubscription() {
  const { data, error } = await supabase
    .from('tenant_subscriptions')
    .select(
      'id, institution_id, plan_id, status, billing_cycle, started_at, ends_at, notes, platform_plans(id, name, slug, price_monthly, price_yearly, features, entitlements)',
    )
    .maybeSingle()
  if (error) throw error
  return data
}

// --- Attendance ---
async function fetchAttendanceForSessions(sessionIds) {
  if (!sessionIds.length) return []
  const chunkSize = 100
  const rows = []
  for (let i = 0; i < sessionIds.length; i += chunkSize) {
    const chunk = sessionIds.slice(i, i + chunkSize)
    const { data, error } = await supabase.from('attendance').select('*').in('session_id', chunk)
    if (error) throw error
    if (data?.length) rows.push(...data)
  }
  return rows
}

export const getAttendance = async () => {
  // Prefer filtered helpers (getAttendanceEnriched / ByClassAndDate) — full dump is expensive
  const { data: sessions, error: sErr } = await supabase
    .from('class_sessions')
    .select('id, class_id, session_date, topic')
    .order('session_date', { ascending: false })
    .limit(500)
  if (sErr) throw sErr
  const byId = Object.fromEntries((sessions || []).map((s) => [s.id, s]))
  const rows = await fetchAttendanceForSessions((sessions || []).map((s) => s.id))
  return rows.map((r) => mapAttendance(r, byId))
}

export const getAttendanceByClass = async (classId) => {
  const { data: sessions, error: sErr } = await supabase
    .from('class_sessions')
    .select('id, class_id, session_date, topic')
    .eq('class_id', classId)
  if (sErr) throw sErr
  const byId = Object.fromEntries((sessions || []).map((s) => [s.id, s]))
  const rows = await fetchAttendanceForSessions((sessions || []).map((s) => s.id))
  return rows.map((r) => mapAttendance(r, byId))
}

export const getAttendanceByClassAndDate = async (classId, date) => {
  const day = String(date).slice(0, 10)
  const { data: session, error: sErr } = await supabase
    .from('class_sessions')
    .select('id, class_id, session_date, topic')
    .eq('class_id', classId)
    .eq('session_date', day)
    .maybeSingle()
  if (sErr) throw sErr
  if (!session) return []
  const rows = await fetchAttendanceForSessions([session.id])
  return rows.map((r) => mapAttendance(r, { [session.id]: session }))
}

/**
 * Filtered attendance for reports. Accepts hook-style keys:
 * dateFrom, dateTo, classId | class_id, classIds, student_id
 */
export const getAttendanceEnriched = async (filters: any = {}) => {
  let sessionQuery = supabase
    .from('class_sessions')
    .select('id, class_id, session_date, topic')

  const dateFrom = filters.dateFrom || filters.date_from
  const dateTo = filters.dateTo || filters.date_to
  const classId = filters.classId || filters.class_id
  const classIds = filters.classIds || filters.class_ids

  if (dateFrom) sessionQuery = sessionQuery.gte('session_date', String(dateFrom).slice(0, 10))
  if (dateTo) sessionQuery = sessionQuery.lte('session_date', String(dateTo).slice(0, 10))
  if (filters.date) sessionQuery = sessionQuery.eq('session_date', String(filters.date).slice(0, 10))
  if (classId && classId !== 'all') sessionQuery = sessionQuery.eq('class_id', classId)
  else if (Array.isArray(classIds) && classIds.length) sessionQuery = sessionQuery.in('class_id', classIds)

  const { data: sessions, error: sErr } = await sessionQuery
  if (sErr) throw sErr
  if (!sessions?.length) return []

  const byId = Object.fromEntries(sessions.map((s) => [s.id, s]))
  let rows = await fetchAttendanceForSessions(sessions.map((s) => s.id))
  if (filters.student_id) rows = rows.filter((r) => r.student_id === filters.student_id)

  const studentIds = [...new Set(rows.map((r) => r.student_id).filter(Boolean))]
  const uniqueClassIds = [...new Set(sessions.map((s) => s.class_id).filter(Boolean))]

  const [profilesRes, classesRes] = await Promise.all([
    studentIds.length
      ? supabase.from('profiles').select('id, full_name, email, student_code').in('id', studentIds)
      : Promise.resolve({ data: [] }),
    uniqueClassIds.length
      ? supabase.from('classes').select('id, name').in('id', uniqueClassIds)
      : Promise.resolve({ data: [] }),
  ])

  const profileById = Object.fromEntries((profilesRes.data || []).map((p) => [p.id, p]))
  const classById = Object.fromEntries((classesRes.data || []).map((c) => [c.id, c]))

  return rows.map((r) => {
    const mapped = mapAttendance(r, byId)
    const profile = profileById[r.student_id]
    const cls = classById[mapped.class_id]
    return {
      ...mapped,
      student: profile
        ? { id: profile.id, name: profile.full_name, student_code: profile.student_code || profile.email?.split('@')[0] }
        : null,
      class: cls ? { id: cls.id, name: cls.name } : null,
    }
  })
}

/** Transactional email via EmailJS (client-side). */
export const sendTransactionalEmail = async ({ trigger, ...payload }) => {
  const { sendEmailJsMessage } = await import('@/lib/emailjs')

  if (trigger === 'payment_due') {
    const studentId = payload.student_id
    if (!studentId) throw new Error('student_id required')
    const student = await getProfile(studentId)
    if (!student?.email) throw new Error('Student has no email')
    const message = payload.message || 'You have an outstanding balance. Please pay soon.'
    const result = await sendEmailJsMessage({
      toEmail: student.email,
      toName: student.name || student.full_name || 'Student',
      subject: 'Payment reminder',
      message,
    })
    if (!result.ok) throw new Error(result.error || 'Email failed')
    return { ok: true, emailed: true, trigger }
  }

  throw new Error(`Email trigger "${trigger}" is not supported via EmailJS yet`)
}

export const sendPaymentReminderEmail = async (studentId, message) =>
  sendTransactionalEmail({
    trigger: 'payment_due',
    student_id: studentId,
    message,
  })

export const bulkUpsertAttendanceWithDuplicatePrevention = async (records) => {
  const list = Array.isArray(records) ? records.filter(Boolean) : []
  if (!list.length) return []

  // Group by class+date — one RPC per day (Mark All Present = 1 network round-trip).
  const groups = new Map()
  for (const rec of list) {
    const classId = rec.class_id
    const date = String(rec.date || '').slice(0, 10)
    if (!classId || !date) continue
    const key = `${classId}|${date}`
    if (!groups.has(key)) groups.set(key, { classId, date, topic: rec.topic || null, rows: [] })
    const g = groups.get(key)
    if (rec.topic && !g.topic) g.topic = rec.topic
    g.rows.push(rec)
  }

  const results = []
  for (const g of groups.values()) {
    const payload = g.rows.map((rec) => {
      const status = ['present', 'absent', 'late', 'excused'].includes(rec.status)
        ? rec.status
        : 'present'
      return {
        student_id: rec.student_id,
        status,
        notes: rec.notes ?? null,
      }
    })

    // Chunk large classes — keep PostgREST/jsonb payload reasonable.
    const chunkSize = 400
    for (let i = 0; i < payload.length; i += chunkSize) {
      const chunk = payload.slice(i, i + chunkSize)
      const { error } = await supabase.rpc('bulk_upsert_attendance', {
        p_class_id: g.classId,
        p_session_date: g.date,
        p_records: chunk,
        p_topic: g.topic,
      })
      if (error) throw error
    }

    // Callers that ignore the return (Mark All Present) stay fast; single-save
    // still gets a stable client-shaped row without a follow-up SELECT.
    for (const rec of g.rows) {
      const status = ['present', 'absent', 'late', 'excused'].includes(rec.status)
        ? rec.status
        : 'present'
      results.push({
        student_id: rec.student_id,
        class_id: g.classId,
        date: g.date,
        status,
        notes: rec.notes ?? null,
      })
    }
  }
  return results
}

export const upsertAttendanceRecord = async (record) => {
  const [row] = await bulkUpsertAttendanceWithDuplicatePrevention([record])
  return row
}

// --- Settlements / withdrawals ---
export const getCommissions = async () => {
  const { data, error } = await supabase
    .from('instructor_settlements')
    .select('*')
    .order('created_at', { ascending: false })
  if (error) throw error
  return enrichSettlements(data || [])
}

export const getAffiliateSettlements = async () => {
  return fetchAllPaged(() =>
    supabase
      .from('affiliate_settlements')
      .select('*')
      .order('created_at', { ascending: false })
      .order('id', { ascending: false }),
  )
}

export const getWithdrawalRequests = async () => {
  const { data, error } = await supabase.from('withdrawals').select('*').order('requested_at', { ascending: false })
  if (error) throw error
  return data || []
}

export const createWithdrawalRequest = async (data) => {
  const me = await getMyProfile()
  const amount = Number(data.amount)
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('INVALID_AMOUNT')
  const isAffiliate = me.role === 'affiliate' || data.affiliate_id
  const payload = isAffiliate
    ? {
        institution_id: me.institution_id,
        instructor_id: null,
        affiliate_id: data.affiliate_id || me.id,
        amount,
        note: data.note || null,
        method: data.method || null,
        payment_details: data.payment_details || null,
        status: 'pending',
      }
    : {
        institution_id: me.institution_id,
        instructor_id: data.instructor_id || me.id,
        affiliate_id: null,
        amount,
        note: data.note || null,
        method: data.method || null,
        payment_details: data.payment_details || null,
        status: 'pending',
      }
  const { data: row, error } = await supabase
    .from('withdrawals')
    .insert(payload)
    .select()
    .single()
  if (error) {
    const msg = String(error.message || '')
    if (/WITHDRAWAL_EXCEEDS_BALANCE|ka badan yahay balance/i.test(msg)) {
      throw new Error('WITHDRAWAL_EXCEEDS_BALANCE')
    }
    throw error
  }
  return row
}

export const updateWithdrawalRequest = async (id, data) => {
  const updates = { ...data }
  if (data.status && data.status !== 'pending') {
    updates.processed_at = new Date().toISOString()
    const me = await getMyProfile()
    updates.processed_by = me.id
  }
  const { data: row, error } = await supabase.from('withdrawals').update(updates).eq('id', id).select().single()
  if (error) {
    const msg = String(error.message || '')
    if (/WITHDRAWAL_EXCEEDS_BALANCE|ka badan yahay balance/i.test(msg)) {
      throw new Error('WITHDRAWAL_EXCEEDS_BALANCE')
    }
    throw error
  }
  return row
}

/** Flat settlement rows (created_at, amount, class_id, …) — UI expects this shape. */
export const getInstructorEarnings = async () => getCommissions()

type CertificateEligibilityOptions = {
  classId?: string | null
  studentId?: string | null
}

type CertificateBatchOptions = CertificateEligibilityOptions & {
  enrollmentIds?: string[] | null
  studentIds?: string[] | null
  layoutKeyOverride?: string | null
}

/** Certificate eligibility rows from DB (class finished + grades + paid + not issued). */
export const listCertificateEligibleEnrollments = async (
  options: CertificateEligibilityOptions = {},
) => {
  const { data, error } = await supabase.rpc('list_certificate_eligible_enrollments', {
    p_class_id: options.classId || null,
    p_student_id: options.studentId || null,
  })
  if (error) throw error
  return Array.isArray(data) ? data : []
}

export const checkEnrollmentCertificateEligibility = async (enrollmentId) => {
  const { data, error } = await supabase.rpc('check_enrollment_certificate_eligibility', {
    p_enrollment_id: enrollmentId,
  })
  if (error) throw error
  return data
}

/** Keep only light metadata in certificate snapshots.
 * Full logo_builder / custom_upload designs are re-read from the live template at PDF time.
 * Storing them on every row froze the browser when generating a class batch.
 */
function slimCertificateTemplateSnapshot(
  snapshot: Record<string, any> | null | undefined,
  layoutKeyOverride: string | null,
  meta: Record<string, any>,
) {
  const snap = snapshot && typeof snapshot === 'object' ? snapshot : {}
  const tpl = snap.template && typeof snap.template === 'object' ? snap.template : {}
  const layoutKey =
    layoutKeyOverride ||
    tpl.layout_key ||
    snap.layout_key ||
    null

  return {
    layout_key: layoutKey,
    template: layoutKey ? { layout_key: layoutKey } : {},
    class_id: meta.class_id || null,
    enrollment_id: meta.enrollment_id || null,
    course_id: meta.course_id || null,
    diploma_id: meta.diploma_id || null,
    class_name: meta.class_name || null,
    program_name: meta.program_name || null,
    course_name: meta.course_name || null,
    diploma_name: meta.diploma_name || null,
  }
}

const CERT_INSERT_CHUNK = 8
const yieldToBrowser = () => new Promise((resolve) => setTimeout(resolve, 0))

/** Auto-generate certificates for eligible enrollments only (DB-gated). */
export const autoGenerateCertificatesBatch = async (options: CertificateBatchOptions = {}) => {
  const enrollmentIds = Array.isArray(options.enrollmentIds)
    ? options.enrollmentIds.filter(Boolean)
    : null
  const studentIds = Array.isArray(options.studentIds) ? options.studentIds.filter(Boolean) : null
  const classId = options.classId || null
  const studentId = options.studentId || (studentIds?.length === 1 ? studentIds[0] : null)
  const layoutKeyOverride = options.layoutKeyOverride || null

  const me = await getMyProfile()
  if (!me?.institution_id) throw new Error('FORBIDDEN')

  const { data: complete } = await supabase.rpc('institution_settings_complete', {
    p_institution_id: me.institution_id,
  })
  if (!complete) throw new Error('INSTITUTION_SETTINGS_INCOMPLETE')

  await yieldToBrowser()

  const eligibilityRows = await listCertificateEligibleEnrollments({
    classId,
    studentId: studentId || null,
  })

  let candidates = (eligibilityRows || []).filter((row) => row?.eligible === true)
  if (enrollmentIds?.length) {
    const allow = new Set(enrollmentIds)
    candidates = candidates.filter((row) => allow.has(row.enrollment_id))
  }
  if (studentIds?.length) {
    const allow = new Set(studentIds)
    candidates = candidates.filter((row) => allow.has(row.student_id))
  }

  const { data: snapshot, error: snapErr } = await supabase.rpc('build_document_branding_snapshot', {
    p_institution_id: me.institution_id,
    p_document_type: 'certificate',
  })
  if (snapErr) throw snapErr

  const toCreate = candidates.map((row) => ({
    id: row.enrollment_id,
    student_id: row.student_id,
    class_id: row.class_id,
  }))
  const totalConsidered = enrollmentIds?.length
    ? enrollmentIds.length
    : (eligibilityRows || []).length
  if (!toCreate.length) {
    return {
      generated: 0,
      skipped: totalConsidered,
      ineligible: (eligibilityRows || []).filter((r) => r?.eligible !== true).length,
      total_processed: totalConsidered,
      certificates: [],
    }
  }

  await yieldToBrowser()

  // Resolve class / course / diploma names for real program data on certificates
  const classIds = [...new Set(toCreate.map((e) => e.class_id).filter(Boolean))]
  const { data: classRows } = classIds.length
    ? await supabase
        .from('classes')
        .select('id, name, course_id, diploma_id, program_type')
        .in('id', classIds)
    : { data: [] }
  const classById = Object.fromEntries((classRows || []).map((c) => [c.id, c]))
  const courseIds = [...new Set((classRows || []).map((c) => c.course_id).filter(Boolean))]
  const diplomaIds = [...new Set((classRows || []).map((c) => c.diploma_id).filter(Boolean))]
  const [{ data: courses }, { data: diplomas }] = await Promise.all([
    courseIds.length
      ? supabase.from('courses').select('id, name').in('id', courseIds)
      : Promise.resolve({ data: [] }),
    diplomaIds.length
      ? supabase.from('diplomas').select('id, name').in('id', diplomaIds)
      : Promise.resolve({ data: [] }),
  ])
  const courseById = Object.fromEntries((courses || []).map((c) => [c.id, c]))
  const diplomaById = Object.fromEntries((diplomas || []).map((d) => [d.id, d]))

  const items = toCreate.map((enr) => {
    const cls = classById[enr.class_id]
    const course = cls?.course_id ? courseById[cls.course_id] : null
    const diploma = cls?.diploma_id ? diplomaById[cls.diploma_id] : null
    const programName = diploma?.name || course?.name || cls?.name || null
    return {
      student_id: enr.student_id,
      class_id: enr.class_id,
      enrollment_id: enr.id,
      template_snapshot: slimCertificateTemplateSnapshot(snapshot, layoutKeyOverride, {
        class_id: enr.class_id,
        enrollment_id: enr.id,
        course_id: cls?.course_id || null,
        diploma_id: cls?.diploma_id || null,
        class_name: cls?.name || null,
        program_name: programName,
        course_name: course?.name || null,
        diploma_name: diploma?.name || null,
      }),
    }
  })

  const created = items.length ? await generateCertificatesBatch(items) : []
  return {
    generated: created.length,
    skipped: Math.max(0, totalConsidered - created.length),
    ineligible: (eligibilityRows || []).filter((r) => r?.eligible !== true).length,
    total_processed: totalConsidered,
    certificates: created,
  }
}

/** Generate certificates for selected enrollment IDs (Report Center student picker). */
export const generateCertificatesForEnrollments = async (enrollmentIds) => {
  return autoGenerateCertificatesBatch({ enrollmentIds: enrollmentIds || [] })
}

export const getInstructorPaymentTransferLog = async (classId) => {
  const { data, error } = await supabase
    .from('instructor_payment_transfer_log')
    .select(
      `
      id, class_id, amount, status, reason, error_message, created_at,
      from_instructor:profiles!instructor_payment_transfer_log_from_instructor_id_fkey(id, full_name),
      to_instructor:profiles!instructor_payment_transfer_log_to_instructor_id_fkey(id, full_name)
    `,
    )
    .eq('class_id', classId)
    .order('created_at', { ascending: false })
  if (error) throw error
  return (data || []).map((row) => ({
    ...row,
    from_instructor: row.from_instructor
      ? {
          id: row.from_instructor.id,
          name: row.from_instructor.full_name,
          full_name: row.from_instructor.full_name,
        }
      : null,
    to_instructor: row.to_instructor
      ? {
          id: row.to_instructor.id,
          name: row.to_instructor.full_name,
          full_name: row.to_instructor.full_name,
        }
      : null,
  }))
}

// --- Phase 2 Academic Ops ---

function mapExam(row) {
  if (!row) return null
  const passing = Number(row.passing_score)
  return {
    ...row,
    total_marks: Number(row.final_marks ?? row.total_marks ?? 0),
    passing_score: Number.isFinite(passing) ? passing : 50,
  }
}

function mapResult(row) {
  if (!row) return null
  const scoreRaw = row.final_score ?? row.raw_score
  const scoreNum =
    scoreRaw === null || scoreRaw === undefined || scoreRaw === ''
      ? null
      : Number(scoreRaw)
  return {
    ...row,
    // Never coerce missing grades to 0 — that looked like a stuck/wrong mark.
    score: Number.isFinite(scoreNum) ? scoreNum : null,
    total_marks: Number(row.total_marks ?? 0) || undefined,
    submission_date: row.graded_at || row.created_at,
  }
}

export const getAssignments = async () => {
  const { data, error } = await supabase.from('assignments').select('*').order('created_at', { ascending: false })
  if (error) throw error
  return data || []
}

export const createAssignment = async (data) => {
  const me = await getMyProfile()
  const { data: row, error } = await supabase
    .from('assignments')
    .insert({
      institution_id: me.institution_id,
      class_id: data.class_id,
      course_id: data.course_id || null,
      title: data.title,
      description: data.description || null,
      due_date: data.due_date || null,
      total_marks: Number(data.total_marks ?? 100),
      weight: Math.min(100, Math.max(0, Number(data.weight ?? 100) || 100)),
      counts_toward_grade: data.counts_toward_grade !== false,
      attachment_url: data.attachment_url || null,
      created_by: me.id,
    })
    .select()
    .single()
  if (error) throw error
  return row
}

export const updateAssignment = async (id, data) => {
  const updates: any = {}
  if (data.title !== undefined) updates.title = data.title
  if (data.description !== undefined) updates.description = data.description
  if (data.class_id !== undefined) updates.class_id = data.class_id
  if (data.course_id !== undefined) updates.course_id = data.course_id || null
  if (data.due_date !== undefined) updates.due_date = data.due_date
  if (data.total_marks !== undefined) updates.total_marks = Number(data.total_marks)
  if (data.weight !== undefined) {
    updates.weight = Math.min(100, Math.max(0, Number(data.weight) || 100))
  }
  if (data.counts_toward_grade !== undefined) {
    updates.counts_toward_grade = data.counts_toward_grade !== false
  }
  if (data.attachment_url !== undefined) updates.attachment_url = data.attachment_url
  const { data: row, error } = await supabase.from('assignments').update(updates).eq('id', id).select().single()
  if (error) throw error
  return row
}

export const deleteAssignment = async (id) => {
  const { error } = await supabase.from('assignments').delete().eq('id', id)
  if (error) throw error
  return true
}

export const getAssignmentSubmissions = async () => {
  const { data, error } = await supabase
    .from('assignment_submissions')
    .select('*')
    .order('submitted_at', { ascending: false })
  if (error) throw error
  return (data || []).map((row) => ({
    ...row,
    grade: row.score,
    score: row.score,
  }))
}

export const createSubmission = async (data) => {
  const me = await getMyProfile()
  const canGrade = me?.role === 'admin' || me?.role === 'staff' || me?.role === 'instructor'
  const scoreRaw = canGrade ? (data.score ?? data.grade) : undefined
  const payload: any = {
    institution_id: me.institution_id,
    assignment_id: data.assignment_id,
    student_id: data.student_id || me.id,
    content: data.content || data.submission_content || null,
    file_url: data.file_url || data.attachment_url || null,
    submitted_at: data.submitted_at || data.submission_date || new Date().toISOString(),
  }
  if (canGrade && scoreRaw !== undefined && scoreRaw !== null && scoreRaw !== '') {
    payload.score = Number(scoreRaw)
  }
  if (canGrade && data.feedback !== undefined) payload.feedback = data.feedback
  if (canGrade && (data.graded_by || scoreRaw != null)) {
    payload.graded_by = data.graded_by || me.id
    payload.graded_at = data.graded_at || new Date().toISOString()
  }

  const { data: row, error } = await supabase
    .from('assignment_submissions')
    .upsert(payload, { onConflict: 'assignment_id,student_id' })
    .select()
    .single()
  if (error) throw error
  return row
}

export const gradeSubmission = async (submissionId, gradeData) => {
  const me = await getMyProfile()
  const scoreRaw = gradeData.score ?? gradeData.grade
  const { data: row, error } = await supabase
    .from('assignment_submissions')
    .update({
      score: scoreRaw != null && scoreRaw !== '' ? Number(scoreRaw) : null,
      feedback: gradeData.feedback ?? null,
      graded_by: me.id,
      graded_at: new Date().toISOString(),
    })
    .eq('id', submissionId)
    .select()
    .single()
  if (error) throw error
  return row
}

// ─── Rating Evaluations (course / instructor feedback; not graded) ───────────

export const getRatingEvaluations = async () => {
  const { data, error } = await supabase
    .from('rating_evaluations')
    .select('*')
    .order('created_at', { ascending: false })
  if (error) throw error
  return data || []
}

export const getRatingQuestions = async (evaluationId?: string) => {
  let q = supabase.from('rating_questions').select('*').order('order_index', { ascending: true })
  if (evaluationId) q = q.eq('evaluation_id', evaluationId)
  const { data, error } = await q
  if (error) throw error
  return data || []
}

export const getRatingResponses = async (evaluationId?: string) => {
  let q = supabase
    .from('rating_responses')
    .select('*')
    .order('submitted_at', { ascending: false })
  if (evaluationId) q = q.eq('evaluation_id', evaluationId)
  const { data, error } = await q
  if (error) throw error
  return data || []
}

export const createRatingEvaluation = async (data: {
  title: string
  description?: string | null
  class_id: string
  course_id?: string | null
  due_date?: string | null
  is_active?: boolean
  questions?: Array<{
    text: string
    type?: 'likert' | 'mcq' | 'text'
    options?: unknown[]
    order_index?: number
  }>
}) => {
  const me = await getMyProfile()
  const { data: row, error } = await supabase
    .from('rating_evaluations')
    .insert({
      institution_id: me.institution_id,
      class_id: data.class_id,
      course_id: data.course_id || null,
      title: data.title,
      description: data.description || null,
      due_date: data.due_date || null,
      is_active: data.is_active !== false,
      created_by: me.id,
    })
    .select()
    .single()
  if (error) throw error

  const questions = Array.isArray(data.questions) ? data.questions : []
  if (questions.length > 0) {
    const payload = questions.map((q, i) => ({
      institution_id: me.institution_id,
      evaluation_id: row.id,
      text: q.text,
      type: q.type || 'likert',
      options: q.options || [],
      order_index: q.order_index ?? i,
    }))
    const { error: qErr } = await supabase.from('rating_questions').insert(payload)
    if (qErr) throw qErr
  }
  return row
}

export const updateRatingEvaluation = async (
  id: string,
  data: {
    title?: string
    description?: string | null
    class_id?: string
    course_id?: string | null
    due_date?: string | null
    is_active?: boolean
    questions?: Array<{
      text: string
      type?: 'likert' | 'mcq' | 'text'
      options?: unknown[]
      order_index?: number
    }>
  }
) => {
  const me = await getMyProfile()
  const updates: Record<string, unknown> = {}
  if (data.title !== undefined) updates.title = data.title
  if (data.description !== undefined) updates.description = data.description
  if (data.class_id !== undefined) updates.class_id = data.class_id
  if (data.course_id !== undefined) updates.course_id = data.course_id || null
  if (data.due_date !== undefined) updates.due_date = data.due_date
  if (data.is_active !== undefined) updates.is_active = data.is_active

  const { data: row, error } = await supabase
    .from('rating_evaluations')
    .update(updates)
    .eq('id', id)
    .select()
    .single()
  if (error) throw error

  if (Array.isArray(data.questions)) {
    const { error: delErr } = await supabase.from('rating_questions').delete().eq('evaluation_id', id)
    if (delErr) throw delErr
    if (data.questions.length > 0) {
      const payload = data.questions.map((q, i) => ({
        institution_id: me.institution_id,
        evaluation_id: id,
        text: q.text,
        type: q.type || 'likert',
        options: q.options || [],
        order_index: q.order_index ?? i,
      }))
      const { error: qErr } = await supabase.from('rating_questions').insert(payload)
      if (qErr) throw qErr
    }
  }
  return row
}

export const deleteRatingEvaluation = async (id: string) => {
  const { error } = await supabase.from('rating_evaluations').delete().eq('id', id)
  if (error) throw error
  return true
}

export const submitRatingResponse = async (data: {
  evaluation_id: string
  answers: Array<{ question_id: string; value: string }>
}) => {
  const me = await getMyProfile()
  const payload = {
    institution_id: me.institution_id,
    evaluation_id: data.evaluation_id,
    student_id: me.id,
    source: 'student',
    answers: data.answers || [],
    submitted_at: new Date().toISOString(),
  }
  const { data: row, error } = await supabase
    .from('rating_responses')
    .upsert(payload, { onConflict: 'evaluation_id,student_id' })
    .select()
    .single()
  if (error) throw error
  return row
}

/** Public token-gated rating form (no login). */
export const getPublicRatingEvaluation = async (token: string) => {
  const { data, error } = await supabase.rpc('get_public_rating_evaluation', {
    p_token: token,
  })
  if (error) throw error
  return data
}

export const submitPublicRatingResponse = async (data: {
  token: string
  answers: Array<{ question_id: string; value: string }>
  /** @deprecated Public forms are anonymous; ignored if provided. */
  respondent_name?: string | null
  respondent_phone?: string | null
}) => {
  const { data: row, error } = await supabase.rpc('submit_public_rating_response', {
    p_token: data.token,
    p_respondent_name: null,
    p_respondent_phone: null,
    p_answers: data.answers || [],
  })
  if (error) throw error
  return row
}

export const rotateRatingPublicToken = async (evaluationId: string) => {
  const { data, error } = await supabase.rpc('rotate_rating_public_token', {
    p_evaluation_id: evaluationId,
  })
  if (error) throw error
  return data as string
}

export const getExams = async () => {
  const { data, error } = await supabase.from('exams').select('*').order('created_at', { ascending: false })
  if (error) throw error
  return (data || []).map(mapExam)
}

export const createExam = async (data) => {
  const me = await getMyProfile()
  const passingRaw = Number(data.passing_score ?? 50)
  const passing_score = Math.min(100, Math.max(0, Number.isFinite(passingRaw) ? passingRaw : 50))
  const courseId = data.course_id || null

  // One manual grading container per class+course (unique index enforced in DB).
  if (courseId) {
    const { data: existing, error: existingErr } = await supabase
      .from('exams')
      .select('*')
      .eq('class_id', data.class_id)
      .eq('course_id', courseId)
      .eq('marking_type', 'manual')
      .order('created_at', { ascending: true })
    if (existingErr) throw existingErr
    if (existing?.length) return mapExam(existing[0])
  }

  const { data: row, error } = await supabase
    .from('exams')
    .insert({
      institution_id: me.institution_id,
      class_id: data.class_id,
      course_id: courseId,
      title: data.title,
      description: data.description || null,
      // Manual grading only — online MCQ exams are disabled.
      marking_type: 'manual',
      final_marks: Number(data.final_marks ?? data.total_marks ?? 100),
      attendance_marks: Number(data.attendance_marks ?? 0),
      weight: Number(data.weight ?? 100),
      passing_score,
      open_time: data.open_time || new Date().toISOString(),
      close_time: data.close_time || new Date(Date.now() + 31536000000).toISOString(),
      is_active: Boolean(data.is_active),
      created_by: me.id,
    })
    .select()
    .single()
  // Concurrent Grade Course clicks: unique index → reuse the winner row.
  if (error?.code === '23505' && courseId) {
    const { data: raced, error: racedErr } = await supabase
      .from('exams')
      .select('*')
      .eq('class_id', data.class_id)
      .eq('course_id', courseId)
      .eq('marking_type', 'manual')
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle()
    if (racedErr) throw racedErr
    if (raced) return mapExam(raced)
  }
  if (error) throw error
  return mapExam(row)
}

export const updateExam = async (id, data) => {
  const updates: any = {}
  if (data.title !== undefined) updates.title = data.title
  if (data.description !== undefined) updates.description = data.description
  if (data.class_id !== undefined) updates.class_id = data.class_id
  if (data.course_id !== undefined) updates.course_id = data.course_id
  // Never allow flipping exams back to online MCQ from the client.
  if (data.marking_type !== undefined) updates.marking_type = 'manual'
  if (data.final_marks !== undefined) updates.final_marks = Number(data.final_marks)
  if (data.total_marks !== undefined) updates.final_marks = Number(data.total_marks)
  if (data.attendance_marks !== undefined) updates.attendance_marks = Number(data.attendance_marks)
  if (data.weight !== undefined) updates.weight = Number(data.weight)
  if (data.passing_score !== undefined) {
    const passingRaw = Number(data.passing_score)
    updates.passing_score = Math.min(100, Math.max(0, Number.isFinite(passingRaw) ? passingRaw : 50))
  }
  if (data.open_time !== undefined) updates.open_time = data.open_time
  if (data.close_time !== undefined) updates.close_time = data.close_time
  if (data.is_active !== undefined) updates.is_active = Boolean(data.is_active)
  const { data: row, error } = await supabase.from('exams').update(updates).eq('id', id).select().single()
  if (error) throw error
  return mapExam(row)
}

export const deleteExam = async (id) => {
  const { error } = await supabase.from('exams').delete().eq('id', id)
  if (error) throw error
  return true
}

export const getResults = async () => {
  // Lean columns — never pull `answers` JSON on the global list (multi-MB on large tenants).
  const data = await fetchAllPaged(() =>
    supabase
      .from('exam_results')
      .select(
        'id, institution_id, exam_id, student_id, enrollment_id, raw_score, final_score, comments, course_project, graded_by, graded_at, created_at',
      )
      .order('created_at', { ascending: false })
      .order('id', { ascending: false }),
  )
  return data.map(mapResult)
}

/** All results for one exam — used when opening a grading dialog so scores cannot hide behind the global page cap. */
export const getResultsForExam = async (examId) => {
  if (!examId) return []
  const data = await fetchAllPaged(() =>
    supabase
      .from('exam_results')
      .select('*')
      .eq('exam_id', examId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false }),
  )
  return data.map(mapResult)
}

/** Fetch a single exam result by id (or by exam_id for the current user). */
export const getExamResultById = async (id) => {
  if (!id) return null
  const byId = await supabase.from('exam_results').select('*').eq('id', id).maybeSingle()
  if (byId.error) throw byId.error
  if (byId.data) return mapResult(byId.data)

  const me = await getMyProfile()
  const byExam = await supabase
    .from('exam_results')
    .select('*')
    .eq('exam_id', id)
    .eq('student_id', me.id)
    .maybeSingle()
  if (byExam.error) throw byExam.error
  return byExam.data ? mapResult(byExam.data) : null
}

export const checkResultExists = async (examId, studentId) => {
  const { data, error } = await supabase
    .from('exam_results')
    .select('*')
    .eq('exam_id', examId)
    .eq('student_id', studentId)
    .maybeSingle()
  if (error) throw error
  return data ? mapResult(data) : null
}

export const createOrUpdateExamResult = async (data) => {
  const me = await getMyProfile()
  // Never coerce blank/missing scores to 0 — that silently wiped existing grades.
  const scoreRaw = data.raw_score ?? data.score ?? data.final_score
  if (scoreRaw === '' || scoreRaw === null || scoreRaw === undefined) {
    throw new Error('Score is required')
  }
  const raw = Number(scoreRaw)
  if (!Number.isFinite(raw)) {
    throw new Error('Invalid score')
  }
  const finalRaw = data.final_score ?? data.score ?? raw
  const final = Number(finalRaw)
  if (!Number.isFinite(final)) {
    throw new Error('Invalid score')
  }

  let enrollmentId = data.enrollment_id || null
  if (!enrollmentId && data.exam_id && data.student_id) {
    const { data: examRow } = await supabase
      .from('exams')
      .select('class_id')
      .eq('id', data.exam_id)
      .maybeSingle()
    if (examRow?.class_id) {
      const { data: enr } = await supabase
        .from('enrollments')
        .select('id')
        .eq('student_id', data.student_id)
        .eq('class_id', examRow.class_id)
        .maybeSingle()
      enrollmentId = enr?.id || null
    }
  }

  const payload: Record<string, unknown> = {
    institution_id: data.institution_id || me.institution_id,
    exam_id: data.exam_id,
    student_id: data.student_id,
    raw_score: raw,
    final_score: final,
    answers: data.answers || [],
    comments: data.comments || null,
    graded_by: me.id,
    graded_at: new Date().toISOString(),
  }
  if (enrollmentId) payload.enrollment_id = enrollmentId
  if (data.course_project !== undefined) {
    payload.course_project = data.course_project || null
  }
  const { data: row, error } = await supabase
    .from('exam_results')
    .upsert(payload, { onConflict: 'exam_id,student_id' })
    .select()
    .single()
  if (error) throw error
  return mapResult(row)
}

export const createResult = createOrUpdateExamResult
export const upsertResult = createOrUpdateExamResult

export const updateResult = async (id, data) => {
  const updates: any = {}
  if (data.raw_score !== undefined) updates.raw_score = Number(data.raw_score)
  if (data.final_score !== undefined) updates.final_score = Number(data.final_score)
  if (data.score !== undefined) {
    updates.raw_score = Number(data.score)
    updates.final_score = Number(data.score)
  }
  if (data.answers !== undefined) updates.answers = data.answers
  if (data.comments !== undefined) updates.comments = data.comments
  if (data.course_project !== undefined) updates.course_project = data.course_project || null
  updates.graded_at = new Date().toISOString()
  const { data: row, error } = await supabase.from('exam_results').update(updates).eq('id', id).select().single()
  if (error) throw error
  return mapResult(row)
}

export const deleteResult = async (id) => {
  const { error } = await supabase.from('exam_results').delete().eq('id', id)
  if (error) throw error
  return true
}

export const getGradebookEntries = async () => {
  return fetchAllPaged(() =>
    supabase
      .from('gradebook_entries')
      .select('*')
      .order('synced_at', { ascending: false })
      .order('id', { ascending: false }),
  )
}

export const finalizeGradebook = async (classId) => {
  const { data, error } = await supabase.rpc('finalize_gradebook', { p_class_id: classId })
  if (error) throw error
  return data
}

/** Issue/refresh one student transcript so QR appears without class-wide Sync. */
export const ensureStudentTranscript = async (classId, studentId = null) => {
  const { data, error } = await supabase.rpc('ensure_student_transcript', {
    p_class_id: classId,
    p_student_id: studentId || null,
  })
  if (error) throw error
  return data
}

export const getTranscripts = async () => {
  // List only — nested transcript_entries (~5k rows) made every login crawl.
  // Detail views load entries via getTranscriptById / getTranscriptEntries.
  const { data, error } = await supabase
    .from('transcripts')
    .select('*')
    .order('issued_at', { ascending: false })
  if (error) throw error
  return data || []
}

export const getTranscriptById = async (id) => {
  if (!id) return null
  const { data, error } = await supabase
    .from('transcripts')
    .select('*, entries:transcript_entries(*)')
    .eq('id', id)
    .maybeSingle()
  if (error) throw error
  return data
}

/**
 * Course project titles already snapshotted onto issued transcripts for one class+course.
 * Used to re-hydrate the exam grading form when exam_results.course_project was wiped.
 */
export const getTranscriptCourseProjects = async (classId, courseId) => {
  if (!classId || !courseId) return []
  const { data, error } = await supabase
    .from('transcript_entries')
    .select(
      'course_project, transcript:transcripts!inner(student_id, class_id, status)',
    )
    .eq('course_id', courseId)
    .eq('transcript.class_id', classId)
    .neq('transcript.status', 'revoked')
    .not('course_project', 'is', null)
  if (error) throw error

  const byStudent = new Map()
  for (const row of data || []) {
    const studentId = row?.transcript?.student_id
    const project = String(row?.course_project || '').trim()
    if (!studentId || !project) continue
    if (!byStudent.has(studentId)) byStudent.set(studentId, project)
  }
  return Array.from(byStudent.entries()).map(([student_id, course_project]) => ({
    student_id,
    course_project,
  }))
}

export const getTranscriptEntries = async () => {
  const { data, error } = await supabase.from('transcript_entries').select('*')
  if (error) throw error
  return data || []
}

export const getAllCertificates = async () => {
  // Omit heavy template_snapshot jsonb — list/PDF use live institution template.
  // Full snapshot is loaded on demand via getCertificateById (view/download).
  // Note: certificates has no updated_at column.
  const { data, error } = await supabase
    .from('certificates')
    .select(
      'id, institution_id, student_id, enrollment_id, class_id, certificate_number, status, issued_at, issued_by, verification_code, created_at',
    )
    .order('issued_at', { ascending: false })
  if (error) throw error
  return enrichCertificates(data || [])
}

export const getCertificateById = async (id) => {
  const { data, error } = await supabase.from('certificates').select('*').eq('id', id).maybeSingle()
  if (error) throw error
  if (!data) return null
  const [enriched] = await enrichCertificates([data])
  return enriched || data
}

export const getCertificatesByStudent = async (studentId) => {
  const { data, error } = await supabase
    .from('certificates')
    .select('*')
    .eq('student_id', studentId)
    .order('issued_at', { ascending: false })
  if (error) throw error
  return enrichCertificates(data || [])
}

/** Attach student / class / course / diploma for certificate list & PDF. */
async function enrichCertificates(rows) {
  if (!rows?.length) return []
  const studentIds = [...new Set(rows.map((r) => r.student_id).filter(Boolean))]
  const classIds = [...new Set(rows.map((r) => r.class_id).filter(Boolean))]

  const [{ data: profiles }, { data: classRows }] = await Promise.all([
    studentIds.length
      ? supabase.from('profiles').select('id, full_name, email, student_code, avatar_url').in('id', studentIds)
      : Promise.resolve({ data: [] }),
    classIds.length
      ? supabase
          .from('classes')
          .select('id, name, course_id, diploma_id, program_type')
          .in('id', classIds)
      : Promise.resolve({ data: [] }),
  ])

  const courseIds = [...new Set((classRows || []).map((c) => c.course_id).filter(Boolean))]
  const diplomaIds = [...new Set((classRows || []).map((c) => c.diploma_id).filter(Boolean))]
  const [{ data: courses }, { data: diplomas }] = await Promise.all([
    courseIds.length
      ? supabase.from('courses').select('id, name').in('id', courseIds)
      : Promise.resolve({ data: [] }),
    diplomaIds.length
      ? supabase.from('diplomas').select('id, name').in('id', diplomaIds)
      : Promise.resolve({ data: [] }),
  ])

  const studentById = Object.fromEntries(
    (profiles || []).map((p) => [
      p.id,
      mapStudent(p),
    ]),
  )
  const courseById = Object.fromEntries((courses || []).map((c) => [c.id, c]))
  const diplomaById = Object.fromEntries((diplomas || []).map((d) => [d.id, d]))
  const classById = Object.fromEntries(
    (classRows || []).map((c) => [
      c.id,
      {
        ...c,
        course: c.course_id ? courseById[c.course_id] : null,
        diploma: c.diploma_id ? diplomaById[c.diploma_id] : null,
      },
    ]),
  )

  return rows.map((row) => {
    const cls = row.class_id ? classById[row.class_id] : null
    const snap = row.template_snapshot || {}
    const course =
      cls?.course ||
      (snap.course_id ? courseById[snap.course_id] : null) ||
      (snap.course_name ? { id: snap.course_id, name: snap.course_name } : null)
    const diploma =
      cls?.diploma ||
      (snap.diploma_id ? diplomaById[snap.diploma_id] : null) ||
      (snap.diploma_name ? { id: snap.diploma_id, name: snap.diploma_name } : null)
    const programFallback = snap.program_name
      ? { name: snap.program_name }
      : cls
        ? { name: cls.name }
        : null

    return {
      ...row,
      student: studentById[row.student_id] || row.student || null,
      class: cls || (snap.class_name ? { id: row.class_id, name: snap.class_name } : null),
      course: course || (!diploma ? programFallback : null),
      diploma: diploma || null,
      serial_number: row.certificate_number,
      date_issued: row.issued_at || row.date_issued || null,
    }
  })
}

export const getCertificateByStudentAndCourse = async (studentId, courseId) => {
  const { data, error } = await supabase
    .from('certificates')
    .select('*')
    .eq('student_id', studentId)
    .contains('template_snapshot', { course_id: courseId })
    .maybeSingle()
  if (error) throw error
  return data
}

export const getCertificateByStudentAndDiploma = async (studentId, diplomaId) => {
  const { data, error } = await supabase
    .from('certificates')
    .select('*')
    .eq('student_id', studentId)
    .contains('template_snapshot', { diploma_id: diplomaId })
    .maybeSingle()
  if (error) throw error
  return data
}

export const generateCertificatesBatch = async (items) => {
  const me = await getMyProfile()
  const pending = items || []
  if (!pending.length) return []

  const { data: serials, error: allocErr } = await supabase.rpc('allocate_certificate_numbers', {
    p_count: pending.length,
  })
  if (allocErr) throw allocErr
  const numbers = Array.isArray(serials) ? serials.map((n) => String(n)) : []
  if (numbers.length !== pending.length) throw new Error('CERTIFICATE_NUMBER_EXHAUSTED')

  const created = []
  for (let offset = 0; offset < pending.length; offset += CERT_INSERT_CHUNK) {
    const slice = pending.slice(offset, offset + CERT_INSERT_CHUNK)
    const rows = slice.map((item, i) => ({
      institution_id: me.institution_id,
      student_id: item.student_id,
      enrollment_id: item.enrollment_id || null,
      class_id: item.class_id || null,
      certificate_number: numbers[offset + i],
      status: 'issued',
      issued_by: me.id,
      template_snapshot: item.template_snapshot || item || {},
    }))
    // Light select — avoid shipping fat jsonb back to the browser on every chunk
    const { data, error } = await supabase
      .from('certificates')
      .insert(rows)
      .select(
        'id, institution_id, student_id, enrollment_id, class_id, certificate_number, status, issued_at, verification_code',
      )
    if (error) {
      const msg = String(error.message || error.code || '')
      if (/CERTIFICATE_ALREADY_ISSUED|uq_certificates_enrollment_issued|23505/i.test(msg)) {
        throw new Error('CERTIFICATE_ALREADY_ISSUED')
      }
      if (/CLASS_NOT_FINISHED/i.test(msg)) throw new Error('CLASS_NOT_FINISHED')
      if (/GRADES_INCOMPLETE/i.test(msg)) throw new Error('GRADES_INCOMPLETE')
      if (/BALANCE_OUTSTANDING/i.test(msg)) throw new Error('BALANCE_OUTSTANDING')
      if (/CERTIFICATE_ENROLLMENT_REQUIRED/i.test(msg)) throw new Error('CERTIFICATE_ENROLLMENT_REQUIRED')
      if (/INSTITUTION_SETTINGS_INCOMPLETE/i.test(msg)) throw new Error('INSTITUTION_SETTINGS_INCOMPLETE')
      throw error
    }
    if (data?.length) created.push(...data)
    if (offset + CERT_INSERT_CHUNK < pending.length) {
      await yieldToBrowser()
    }
  }
  return created
}

export const updateCertificateStatus = async (id, status) => {
  const { data, error } = await supabase
    .from('certificates')
    .update({ status })
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  return data
}

export const deleteCertificate = async (id) => {
  const { error } = await supabase.from('certificates').delete().eq('id', id)
  if (error) throw error
  return true
}

/** Hard-delete many certificates in one request (Report Center bulk action). */
export const deleteCertificates = async (ids: string[]) => {
  const list = Array.isArray(ids) ? [...new Set(ids.filter(Boolean))] : []
  if (!list.length) return true
  const { error } = await supabase.from('certificates').delete().in('id', list)
  if (error) throw error
  return true
}

export const verifyDocumentById = async (code) => {
  const { data, error } = await supabase.rpc('verify_credential', { p_code: code })
  if (error) throw error
  return data
}

export const verifyTranscriptCredential = async (code) => verifyDocumentById(code)

export const getNotifications = async () => []
export const markNotificationRead = async (_id = undefined) => true

function mapRegistrationInquiry(row) {
  if (!row) return null
  return {
    ...row,
    student_name: row.full_name,
    student_email: row.email,
    student_phone: row.phone,
    year: row.year_of_study,
    submitted_at: row.created_at,
  }
}

export const getGeneralRegistrations = async () => {
  const { data, error } = await supabase
    .from('registration_inquiries')
    .select(`
      *,
      class:classes(
        id,
        name,
        program_type,
        course_id,
        diploma_id,
        course:courses(id, name),
        diploma:diplomas(id, name)
      ),
      preferred_course:courses!preferred_course_id(id, name),
      preferred_diploma:diplomas!preferred_diploma_id(id, name)
    `)
    .order('created_at', { ascending: false })
  if (error) throw error
  return (data || []).map((row) => {
    const preferredCourse = row.preferred_course || null
    const preferredDiploma = row.preferred_diploma || null
    const classRow = row.class || null
    const classCourse = classRow?.course || null
    const classDiploma = classRow?.diploma || null
    const programName =
      preferredCourse?.name ||
      preferredDiploma?.name ||
      classCourse?.name ||
      classDiploma?.name ||
      classRow?.name ||
      null
    const programType = preferredCourse
      ? 'course'
      : preferredDiploma
        ? 'diploma'
        : classCourse
          ? 'course'
          : classDiploma
            ? 'diploma'
            : classRow?.program_type || null
    return {
      ...mapRegistrationInquiry(row),
      class: classRow,
      preferred_course: preferredCourse,
      preferred_diploma: preferredDiploma,
      program_name: programName,
      program_type: programType,
    }
  })
}

export const getPublicClassesBySubdomain = async (subdomain, affiliateId = null) => {
  const slug = String(subdomain || resolvePublicTenantSubdomain() || '').trim()
  if (!slug) return []
  const { data, error } = await supabase.rpc('get_public_classes', {
    p_subdomain: slug,
    p_affiliate_id: affiliateId || null,
  })
  if (error) throw error
  return Array.isArray(data) ? data : []
}

/**
 * Public registration Preferred Program/Class options.
 * When Manage Programs restriction is on: returns checked courses/diplomas.
 * Otherwise: returns active classes.
 */
export const getPublicRegistrationOptionsBySubdomain = async (subdomain, affiliateId = null) => {
  const slug = String(subdomain || resolvePublicTenantSubdomain() || '').trim()
  if (!slug) return []
  const { data, error } = await supabase.rpc('get_public_registration_options', {
    p_subdomain: slug,
    p_affiliate_id: affiliateId || null,
  })
  if (error) throw error
  return Array.isArray(data) ? data : []
}

/** Admin/Staff: load which programs appear on Online Registration or an affiliate referral form. */
export const getRegistrationFormPrograms = async (affiliateId = null) => {
  const { data, error } = await supabase.rpc('get_registration_form_programs', {
    p_affiliate_id: affiliateId || null,
  })
  if (error) throw error
  const raw = data && typeof data === 'object' ? data : {}
  return {
    is_restricted: Boolean(raw.is_restricted),
    programs: Array.isArray(raw.programs) ? raw.programs : [],
  }
}

/** Admin/Staff: save program allow-list for Online Registration or an affiliate referral form. */
export const setRegistrationFormPrograms = async ({
  isRestricted,
  programs = [],
  affiliateId = null,
}: {
  isRestricted?: boolean
  programs?: Array<{ program_type?: string; program_id?: string }>
  affiliateId?: string | null
} = {}) => {
  const list = (Array.isArray(programs) ? programs : [])
    .map((p) => ({
      program_type: p.program_type === 'diploma' ? 'diploma' : 'course',
      program_id: p.program_id,
    }))
    .filter((p) => p.program_id)
  const { data, error } = await supabase.rpc('set_registration_form_programs', {
    p_is_restricted: Boolean(isRestricted),
    p_programs: list,
    p_affiliate_id: affiliateId || null,
  })
  if (error) throw error
  const raw = data && typeof data === 'object' ? data : {}
  return {
    is_restricted: Boolean(raw.is_restricted),
    programs: Array.isArray(raw.programs) ? raw.programs : [],
  }
}

export const getPublicInstitutionBySubdomain = async (subdomain) => {
  const slug = String(subdomain || resolvePublicTenantSubdomain() || '').trim()
  if (slug) {
    const { data, error } = await supabase.rpc('get_public_institution', { p_subdomain: slug })
    if (error) throw error
    const raw = Array.isArray(data) ? data[0] : data
    if (!raw) return null
    if (typeof raw === 'string') {
      try {
        return JSON.parse(raw)
      } catch {
        return null
      }
    }
    return raw
  }

  // Custom domain host with no slug yet — resolve by hostname
  if (typeof window !== 'undefined' && isLikelyCustomTenantHost(window.location.hostname)) {
    return getPublicInstitutionByHost(window.location.hostname)
  }
  return null
}

/** Public institution lookup by verified custom domain host (apex or www). */
export const getPublicInstitutionByHost = async (host) => {
  const h = String(host || (typeof window !== 'undefined' ? window.location.hostname : '') || '')
    .trim()
    .toLowerCase()
    .split(':')[0]
  if (!h) return null
  const { data, error } = await supabase.rpc('get_public_institution_by_host', { p_host: h })
  if (error) throw error
  let raw = Array.isArray(data) ? data[0] : data
  if (!raw) return null
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw)
    } catch {
      return null
    }
  }
  if (raw?.subdomain) {
    cacheTenantForHost(h, raw.subdomain)
    if (h.startsWith('www.')) cacheTenantForHost(h.slice(4), raw.subdomain)
    else cacheTenantForHost(`www.${h}`, raw.subdomain)
  }
  return raw
}

/**
 * Resolve tenant slug for public pages, including async custom-domain hosts.
 */
export const ensurePublicTenantSubdomain = async () => {
  const sync = resolvePublicTenantSubdomain()
  if (sync) return sync
  if (typeof window === 'undefined') return ''
  if (!isLikelyCustomTenantHost(window.location.hostname)) return ''
  const inst = await getPublicInstitutionByHost(window.location.hostname)
  return String(inst?.subdomain || '').trim().toLowerCase()
}

export type CustomDomainStatus = {
  ok?: boolean
  custom_domain?: string | null
  custom_domain_www?: boolean
  custom_domain_status?: string
  custom_domain_verified_at?: string | null
  custom_domain_error?: string | null
  verification_token?: string | null
  dns?: {
    apex: string
    www: string
    records: Array<{
      type: string
      host: string
      hostFull: string
      value: string
      note?: string
    }>
  } | null
  dns_check?: {
    ok: boolean
    txtOk: boolean
    aOk: boolean
    cnameOk: boolean
    issues: string[]
    observed: {
      txt: string[]
      a: string[]
      apexCname?: string[]
      cname: string[]
      wwwA?: string[]
      ns?: string[]
    }
  }
  fallback_subdomain?: string | null
  verified?: boolean
  message?: string
  error?: string
}

/** Institution admin — manage custom domain via edge function (never client DB write). */
export const manageCustomDomain = async (
  action: 'start' | 'verify' | 'disconnect' | 'status',
  domain?: string,
): Promise<CustomDomainStatus> => {
  const payload: Record<string, string> = { action }
  if (domain) payload.domain = domain
  const { data, error } = await supabase.functions.invoke('manage-custom-domain', {
    body: payload,
  })
  if (error) throw error
  if (data?.error && data.error !== 'RATE_LIMITED' && !data?.custom_domain_status) {
    const err = new Error(data.message || data.error)
    ;(err as any).code = data.error
    throw err
  }
  if (data?.error === 'RATE_LIMITED') {
    const err = new Error(data.message || 'RATE_LIMITED')
    ;(err as any).code = 'RATE_LIMITED'
    throw err
  }
  return data as CustomDomainStatus
}

/**
 * Option B — public form creates a pending registration inquiry only.
 * Admin/Staff approve later via approve-registration-inquiry edge function.
 */
export const submitGeneralRegistration = async (formData) => {
  const subdomain =
    String(formData.subdomain || resolvePublicTenantSubdomain() || '').trim()
  if (!subdomain) throw new Error('INSTITUTION_NOT_FOUND')

  const affiliateRaw = formData.affiliate_id
  const affiliateId =
    affiliateRaw && affiliateRaw !== 'none' ? affiliateRaw : null

  // Preferred program/class is optional. Values may be:
  // - "none" → skip
  // - "course:<uuid>" / "diploma:<uuid>" → managed program selection
  // - plain uuid → active class id (unrestricted form)
  const optionRaw = String(formData.class_id || formData.option_id || '').trim()
  let classId = null
  let preferredCourseId = formData.preferred_course_id || null
  let preferredDiplomaId = formData.preferred_diploma_id || null

  if (optionRaw && optionRaw !== 'none') {
    if (optionRaw.startsWith('course:')) {
      preferredCourseId = optionRaw.slice('course:'.length) || null
      classId = formData.resolved_class_id || null
    } else if (optionRaw.startsWith('diploma:')) {
      preferredDiplomaId = optionRaw.slice('diploma:'.length) || null
      classId = formData.resolved_class_id || null
    } else {
      classId = optionRaw
    }
  }

  const { data, error } = await supabase.rpc('submit_registration_inquiry', {
    p_subdomain: subdomain,
    p_full_name: formData.student_name || formData.full_name,
    p_email: formData.student_email || formData.email,
    p_phone: formData.student_phone || formData.phone || null,
    p_university: formData.university || null,
    p_faculty: formData.faculty || null,
    p_year_of_study: formData.year || formData.year_of_study || null,
    p_class_id: classId,
    p_affiliate_id: affiliateId,
    p_notes: formData.notes || null,
    p_preferred_course_id: preferredCourseId,
    p_preferred_diploma_id: preferredDiplomaId,
  })

  if (error) {
    const msg = String(error.message || 'REGISTRATION_FAILED')
    const code = msg.split(':')[0].trim()
    throw new Error(code || msg)
  }

  if (data?.id) {
    return {
      id: data.id,
      status: data.status || 'pending',
      institution_name: data.institution_name || null,
      pending: true,
    }
  }

  throw new Error('REGISTRATION_FAILED')
}

export const writeTenantAuditLog = async (action, entityType = null, entityId = null, metadata: any = {}) => {
  try {
    const { error } = await supabase.rpc('write_tenant_audit_log', {
      p_action: action,
      p_entity_type: entityType,
      p_entity_id: entityId != null ? String(entityId) : null,
      p_metadata: metadata || {},
    })
    if (error) console.warn('[writeTenantAuditLog]', error.message)
  } catch (err) {
    console.warn('[writeTenantAuditLog]', err)
  }
}

export const checkRegistrationDuplicates = async (email, phone) => {
  const normalized = String(email || '').trim().toLowerCase()
  if (!normalized) return { emailExists: false, phoneExists: false, exists: false }

  // Tenant-scoped check via authenticated admin inbox OR public submit validation.
  // Public callers rely on RPC exceptions; authenticated staff can peek profiles.
  try {
    const me = await getMyProfile()
    if (!me?.institution_id) return { emailExists: false, phoneExists: false, exists: false }

    const { data: byEmail } = await supabase
      .from('profiles')
      .select('id')
      .eq('institution_id', me.institution_id)
      .ilike('email', normalized)
      .limit(1)

    let phoneExists = false
    if (phone) {
      const { data: byPhone } = await supabase
        .from('profiles')
        .select('id')
        .eq('institution_id', me.institution_id)
        .eq('phone', String(phone).trim())
        .limit(1)
      phoneExists = (byPhone || []).length > 0
    }

    const emailExists = (byEmail || []).length > 0
    return { emailExists, phoneExists, exists: emailExists || phoneExists }
  } catch {
    return { emailExists: false, phoneExists: false, exists: false }
  }
}

async function readFunctionPayload(data, error) {
  let payload = data
  if (error) {
    try {
      const ctx = error.context
      if (ctx && typeof ctx.json === 'function') payload = await ctx.json()
      else if (ctx && typeof ctx.text === 'function') {
        const text = await ctx.text()
        payload = text ? JSON.parse(text) : null
      }
    } catch {
      /* keep */
    }
  }
  return payload
}

export const requestPasswordReset = async ({ identifier, subdomain, redirectTo }) => {
  const { data, error } = await supabase.functions.invoke('request-password-reset', {
    body: {
      identifier: String(identifier || '').trim(),
      subdomain: String(subdomain || '').trim().toLowerCase() || undefined,
      redirect_to: redirectTo,
    },
  })
  const payload = await readFunctionPayload(data, error)
  if (payload?.error === 'SERVER_MISCONFIGURED' || payload?.error === 'RESEND_NOT_CONFIGURED') {
    throw new Error('EMAIL_NOT_CONFIGURED')
  }
  return { ok: true }
}

export const updateGeneralRegistration = async (id, updates) => {
  const me = await getMyProfile()
  if (!me || !['admin', 'staff'].includes(me.role)) throw new Error('FORBIDDEN')

  if (updates.status === 'rejected') {
    const { data, error } = await supabase.functions.invoke('reject-registration-inquiry', {
      body: {
        inquiry_id: id,
        rejection_reason: updates.rejection_reason || '',
      },
    })
    const payload = await readFunctionPayload(data, error)
    if (payload?.error) {
      throw new Error(String(payload.error).split(':')[0].trim())
    }
    if (!payload?.id) throw new Error(error?.message || 'UPDATE_FAILED')

    await writeTenantAuditLog('registration.rejected', 'registration_inquiry', id, {
      rejection_reason: updates.rejection_reason || null,
      emailed: !!payload.emailed,
    })

    const { data: row, error: fetchErr } = await supabase
      .from('registration_inquiries')
      .select('*')
      .eq('id', id)
      .single()
    if (fetchErr) throw fetchErr
    return { ...mapRegistrationInquiry(row), emailed: !!payload.emailed }
  }

  const allowed: any = {}
  if (updates.status !== undefined) allowed.status = updates.status
  if (updates.rejection_reason !== undefined) allowed.rejection_reason = updates.rejection_reason
  if (updates.notes !== undefined) allowed.notes = updates.notes
  allowed.updated_at = new Date().toISOString()

  const { data, error } = await supabase
    .from('registration_inquiries')
    .update(allowed)
    .eq('id', id)
    .select('*')
    .single()
  if (error) throw error

  return mapRegistrationInquiry(data)
}

/**
 * Approve a public inquiry (Option B) via edge function — idempotent.
 * Sends welcome email with temp password when a new account is created.
 */
export const approveRegistrationInquiry = async (id) => {
  const me = await getMyProfile()
  if (!me || !['admin', 'staff'].includes(me.role)) throw new Error('FORBIDDEN')

  const { data, error } = await supabase.functions.invoke('approve-registration-inquiry', {
    body: { inquiry_id: id },
  })

  let payload = data
  if (error) {
    try {
      const ctx = error.context
      if (ctx && typeof ctx.json === 'function') payload = await ctx.json()
      else if (ctx && typeof ctx.text === 'function') {
        const text = await ctx.text()
        payload = text ? JSON.parse(text) : null
      }
    } catch {
      /* keep */
    }
  }

  if (payload?.error) {
    throw new Error(String(payload.error).split(':')[0].trim())
  }
  if (!payload?.email && !payload?.id) {
    throw new Error(error?.message || 'APPROVE_FAILED')
  }

  // Welcome email is sent by approve-registration-inquiry via Resend.
  const emailed = Boolean(payload.emailed)
  const emailSkipped = Boolean(payload.email_skipped)
  const emailError =
    emailed || emailSkipped
      ? null
      : payload.password && payload.email && !payload.already_approved
        ? 'WELCOME_EMAIL_FAILED'
        : null

  if (emailError) {
    console.warn('[approveRegistrationInquiry] welcome email failed', payload.email_error)
  }

  return {
    name: payload.name,
    email: payload.email,
    student_code: payload.student_code || payload.email?.split('@')[0],
    password: payload.password || null,
    already_approved: !!payload.already_approved,
    enrolled: !!payload.enrolled,
    class_id: payload.class_id || null,
    emailed,
    email_skipped: emailSkipped,
    email_error: emailError,
  }
}

export const deleteRegistrationRecord = async (id) => {
  const { error } = await supabase.from('registration_inquiries').delete().eq('id', id)
  if (error) throw error
  await writeTenantAuditLog('registration.deleted', 'registration_inquiry', id, {})
  return true
}

export const getRegistrationForm = async () => null
export const submitRegistration = async (formData) => submitGeneralRegistration(formData)

export const getDocumentRequests = async () => []
export const createDocumentRequest = async (_data = undefined) => {
  throw notReady('Documents')
}
export const updateDocumentRequest = async (_id = undefined, _updates = undefined) => {
  throw notReady('Documents')
}

// =====================================================================
// Finance module upgrade — consultancy, other income, expenses, payroll,
// certificate fee (program-level).
// =====================================================================

// --- Consultancy ---
export const getConsultancyEngagements = async () => {
  const { data, error } = await supabase
    .from('consultancy_engagements')
    .select('*')
    .order('created_at', { ascending: false })
  if (error) throw error
  return data || []
}

export const createConsultancyEngagement = async (payload) => {
  const me = await getMyProfile()
  const row = {
    institution_id: me.institution_id,
    client_name: payload.client_name,
    program_name: payload.program_name,
    instructor_id: payload.instructor_id || null,
    billing_type: payload.billing_type || 'monthly',
    monthly_rate: Number(payload.monthly_rate) || 0,
    unit_rate: Number(payload.unit_rate) || 0,
    quantity: Number(payload.quantity) || 0,
    fixed_amount: Number(payload.fixed_amount) || 0,
    start_month: payload.start_month || null,
    end_month: payload.end_month || null,
    status: payload.status || 'active',
    notes: payload.notes || null,
    created_by: me.id,
  }
  const { data, error } = await supabase.from('consultancy_engagements').insert(row).select().single()
  if (error) throw error
  return data
}

export const updateConsultancyEngagement = async (id, updates) => {
  const row: Record<string, any> = { ...updates }
  if ('instructor_id' in row) row.instructor_id = row.instructor_id || null
  if ('monthly_rate' in row) row.monthly_rate = Number(row.monthly_rate) || 0
  if ('fixed_amount' in row) row.fixed_amount = Number(row.fixed_amount) || 0
  if ('unit_rate' in row) row.unit_rate = Number(row.unit_rate) || 0
  if ('quantity' in row) row.quantity = Number(row.quantity) || 0
  if ('start_month' in row) row.start_month = row.start_month || null
  if ('end_month' in row) row.end_month = row.end_month || null
  if ('notes' in row) row.notes = row.notes || null

  const { data, error } = await supabase
    .from('consultancy_engagements')
    .update(row)
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  return data
}

export const deleteConsultancyEngagement = async (id) => {
  const { error } = await supabase.from('consultancy_engagements').delete().eq('id', id)
  if (error) throw error
  return true
}

export const getConsultancyPayments = async () => {
  const { data, error } = await supabase
    .from('consultancy_payments')
    .select('*')
    .order('paid_at', { ascending: false })
  if (error) throw error
  return data || []
}

export const createConsultancyPayment = async (payload) => {
  const me = await getMyProfile()
  const amount = Number(payload.amount)
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('INVALID_AMOUNT')
  const row = {
    institution_id: me.institution_id,
    engagement_id: payload.engagement_id,
    amount,
    method: payload.method || 'cash',
    note: payload.note || null,
    recorded_by: me.id,
  }
  const { data, error } = await supabase.from('consultancy_payments').insert(row).select().single()
  if (error) throw error
  return data
}

// --- Other income ---
export const getOtherIncome = async () => {
  const { data, error } = await supabase
    .from('other_income')
    .select('*')
    .order('transaction_date', { ascending: false })
  if (error) throw error
  return data || []
}

export const createOtherIncome = async (payload) => {
  const me = await getMyProfile()
  const amount = Number(payload.amount)
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('INVALID_AMOUNT')
  const row = {
    institution_id: me.institution_id,
    source: payload.source,
    category: payload.category || null,
    amount,
    transaction_date: payload.transaction_date || new Date().toISOString().slice(0, 10),
    method: payload.method || 'cash',
    reference: payload.reference || null,
    description: payload.description || null,
    recorded_by: me.id,
  }
  const { data, error } = await supabase.from('other_income').insert(row).select().single()
  if (error) throw error
  return data
}

export const updateOtherIncome = async (id, updates) => {
  const row: Record<string, any> = { ...updates }
  if ('amount' in row) row.amount = Number(row.amount) || 0
  if ('category' in row) row.category = row.category || null
  if ('reference' in row) row.reference = row.reference || null
  if ('description' in row) row.description = row.description || null
  const { data, error } = await supabase.from('other_income').update(row).eq('id', id).select().single()
  if (error) throw error
  return data
}

export const deleteOtherIncome = async (id) => {
  const { error } = await supabase.from('other_income').delete().eq('id', id)
  if (error) throw error
  return true
}

// --- Expenses ---
export const getExpenses = async () => {
  const { data, error } = await supabase
    .from('expenses')
    .select('*')
    .order('assigned_month', { ascending: false })
  if (error) throw error
  return data || []
}

export const createExpense = async (payload) => {
  const me = await getMyProfile()
  const amount = Number(payload.amount)
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('INVALID_AMOUNT')
  const row = {
    institution_id: me.institution_id,
    category: payload.category,
    assigned_month: payload.assigned_month,
    payee: payload.payee || null,
    amount,
    description: payload.description || null,
    receipt_url: payload.receipt_url || null,
    payment_date: payload.payment_date || null,
    status: payload.status || 'due',
    is_recurring: Boolean(payload.is_recurring),
    recorded_by: me.id,
  }
  const { data, error } = await supabase.from('expenses').insert(row).select().single()
  if (error) throw error
  return data
}

export const updateExpense = async (id, updates) => {
  const { data, error } = await supabase.from('expenses').update(updates).eq('id', id).select().single()
  if (error) throw error
  return data
}

export const deleteExpense = async (id) => {
  const { error } = await supabase.from('expenses').delete().eq('id', id)
  if (error) throw error
  return true
}

export const getExpenseAuditLog = async (expenseId) => {
  const { data, error } = await supabase
    .from('expense_audit_log')
    .select('*')
    .eq('expense_id', expenseId)
    .order('changed_at', { ascending: false })
  if (error) throw error
  return data || []
}

// --- Payroll ---
export const getEmployees = async () => {
  const { data, error } = await supabase
    .from('employees')
    .select('*')
    .order('full_name', { ascending: true })
  if (error) throw error
  return data || []
}

export const createEmployee = async (payload) => {
  const me = await getMyProfile()
  const row = {
    institution_id: me.institution_id,
    full_name: payload.full_name,
    position: payload.position || null,
    monthly_salary: Number(payload.monthly_salary) || 0,
    profile_id: payload.profile_id || null,
    status: payload.status || 'active',
  }
  const { data, error } = await supabase.from('employees').insert(row).select().single()
  if (error) throw error
  return data
}

export const updateEmployee = async (id, updates) => {
  const { data, error } = await supabase.from('employees').update(updates).eq('id', id).select().single()
  if (error) throw error
  return data
}

export const deleteEmployee = async (id) => {
  const { error } = await supabase.from('employees').delete().eq('id', id)
  if (error) throw error
  return true
}

export const getPayrollRecords = async () => {
  const { data, error } = await supabase
    .from('payroll_records')
    .select('*')
    .order('period_month', { ascending: false })
  if (error) throw error
  return data || []
}

export const generateMonthlyPayroll = async (periodMonth) => {
  const me = await getMyProfile()
  const { data, error } = await supabase.rpc('generate_monthly_payroll', {
    p_institution_id: me.institution_id,
    p_period_month: periodMonth,
  })
  if (error) throw error
  return data || []
}

export const updatePayrollRecord = async (id, updates) => {
  const row: Record<string, any> = { ...updates }
  if ('base_salary' in row) row.base_salary = Number(row.base_salary) || 0
  if ('adjustments' in row) row.adjustments = Number(row.adjustments) || 0
  if ('deductions' in row) row.deductions = Number(row.deductions) || 0
  if ('note' in row) row.note = row.note || null
  const { data, error } = await supabase
    .from('payroll_records')
    .update(row)
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  return data
}

export const deletePayrollRecord = async (id) => {
  const { error } = await supabase.from('payroll_records').delete().eq('id', id)
  if (error) throw error
  return true
}

// --- Certificate fee (program-level: diploma/course) ---
export const setDiplomaCertificateFee = async (diplomaId, amount) => {
  const { data, error } = await supabase
    .from('diplomas')
    .update({ certificate_fee_amount: Number(amount) || 0 })
    .eq('id', diplomaId)
    .select()
    .single()
  if (error) throw error
  return data
}

export const setCourseCertificateFee = async (courseId, amount) => {
  const { data, error } = await supabase
    .from('courses')
    .update({ certificate_fee_amount: Number(amount) || 0 })
    .eq('id', courseId)
    .select()
    .single()
  if (error) throw error
  return data
}

export const createCertificateFeePayment = async ({ enrollment_id, class_id, amount, method, note }) => {
  const me = await getMyProfile()
  const amt = Number(amount)
  if (!Number.isFinite(amt) || amt <= 0) throw new Error('INVALID_AMOUNT')
  let programId = null
  if (class_id) {
    const { data: pid } = await supabase.rpc('class_certificate_program_id', { p_class_id: class_id })
    programId = pid || null
  }
  const row = {
    institution_id: me.institution_id,
    enrollment_id,
    amount: amt,
    method: method || 'cash',
    note: note || null,
    is_certificate_fee: true,
    certificate_program_id: programId,
    status: 'completed',
    recorded_by: me.id,
  }
  const { data, error } = await supabase.from('payments').insert(row).select().single()
  if (error) throw error
  return data
}

export { getSupabaseUrl }
