import type { Session } from '../../middleware/session'

// What this website adds to Express's request and response, as in the
// Funding admin and the HMPPS template.
declare global {
  namespace Express {
    interface Request {
      // The visitor's answers. See server/middleware/session.ts.
      session: Session
    }

    interface Locals {
      // A new random value for each response, which scripts in the page need
      // to run. See server/middleware/setUpWebSecurity.ts.
      cspNonce: string
      // Set for the team, who signed in with the password. See
      // server/middleware/setUpSitePassword.ts.
      team?: boolean
      // When the access of someone who used an access link ends.
      accessEnds?: Date
      // Counts one call to the AI step for this visitor, and says whether they
      // may make it. See server/middleware/setUpVisitorLimits.ts.
      mayUseAi: () => boolean
    }
  }
}

export {}
