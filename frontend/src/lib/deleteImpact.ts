/** One sentence saying how many students a course delete will affect. */
export function describeDeleteImpact(input: {
  classIds: string[]
  enrollments: { class_id?: string; student_id?: string }[]
}): string {
  const ids = new Set(input.classIds)
  const students = new Set(
    input.enrollments.filter((e) => ids.has(String(e.class_id))).map((e) => e.student_id),
  ).size
  return `Affected now: ${students} student(s).`
}
