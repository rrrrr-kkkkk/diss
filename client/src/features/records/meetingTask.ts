export function meetingTask(details: Record<string, unknown>) {
  const value = details.meeting_task
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const { owner, run_id } = value as Record<string, unknown>
  return {
    owner: typeof owner === 'string' ? owner : '',
    runId: typeof run_id === 'string' ? run_id : '',
  }
}
