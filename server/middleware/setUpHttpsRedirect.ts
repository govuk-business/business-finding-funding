import express, { type Router } from 'express'

// Heroku ends HTTPS at its router, as a load balancer will on AWS. In
// production, plain HTTP requests are sent to HTTPS. The app trusts the
// router's X-Forwarded-Proto header to say which it was (see server/app.ts).
export default function setUpHttpsRedirect(production: boolean): Router {
  const router = express.Router()

  if (production) {
    router.use((req, res, next) => {
      if (req.secure) return next()
      return res.redirect(301, `https://${req.headers.host}${req.originalUrl}`)
    })
  }

  return router
}
