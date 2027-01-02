import { formatCurrency } from '@/lib/utils'

/** One sentence saying what a class/course delete will take with it. */
export function describeDeleteImpact(input: {
  classIds: string[]
  enrollments: { class_id?: string; student_id?: string }[]
  payments: { class_id?: string | null; amount?: number | null }[]
}): string {
  const ids = new Set(input.classIds)
  const students = new Set(
    input.enrollments.filter((e) => ids.has(String(e.class_id))).map((e) => e.student_id),
  ).size
  const paid = input.payments.filter((p) => ids.has(String(p.class_id)))
  const total = paid.reduce((sum, p) => sum + Number(p.amount || 0), 0)
  return `Affected now: ${students} student(s) and ${paid.length} payment record(s) worth ${formatCurrency(total)}.`
}
