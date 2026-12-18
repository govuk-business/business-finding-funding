import type { Company } from '../../data/companiesHouse'
import type { Area } from '../../data/postcodes'

export interface FollowUp {
  question: string
  reply?: string
}

// Everything the visitor has told us so far. It is kept in Redis (see
// server/middleware/session.ts) and in emailed links, so keep it small: store option
// values, not their labels.
export interface Answers {
  // Set when the visitor chose to describe their business in their own
  // words. The Companies House questions are not asked on that route.
  route?: 'describe'
  // The visitor's own words. Kept with the session only, never in an emailed
  // link (see withoutOwnWords).
  description?: string
  // The follow-up questions the AI step has asked on that route, and the
  // visitor's replies. The last one has no reply until it is answered. Also
  // kept with the session only.
  followUps?: FollowUp[]
  // True once the page saying where to get help has been shown for this
  // description, so it is not shown again after every reply. Kept with the
  // session only.
  supportShown?: boolean
  companySearch?: string
  company?: Company
  companyConfirmed?: boolean
  useRegisteredAddress?: boolean
  area?: Area
  areaConfirmed?: boolean
  sectors?: string[]
  purposes?: string[]
  premisesInArea?: string
  premisesArea?: Area
  premisesAreaConfirmed?: boolean
  amounts?: string[]
  timeframe?: string
  matchFunding?: string
  equity?: string
  // Ids of the funding schemes the visitor has shortlisted.
  shortlist?: string[]
}

// The answers without the visitor's own words, or anything worked out about
// how they are, for anything that leaves the session, such as an emailed
// link.
export function withoutOwnWords(answers: Answers): Answers {
  const result = { ...answers }
  delete result.description
  delete result.followUps
  delete result.supportShown
  return result
}
