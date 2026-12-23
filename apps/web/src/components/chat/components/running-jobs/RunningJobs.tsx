import { useRoom } from '@familiar-ai/client/react'
import { RunningJob } from './components/running-job'
import type { RunningJobsProps } from './types'

/** Above the composer, the background jobs under way for this room. */
export const RunningJobs = ({ dm }: RunningJobsProps) => {
  const jobs = Object.values(useRoom((state) => state.jobs) ?? {})

  if (!jobs.length) {
    return null
  }
  return (
    <ul aria-label="Background jobs" className="flex flex-col gap-2 px-4 pt-2">
      {jobs.map((job) => (
        <li key={job.id}>
          <RunningJob job={job} dm={dm} />
        </li>
      ))}
    </ul>
  )
}
