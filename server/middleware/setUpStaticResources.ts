import path from 'node:path'
import express, { type Router } from 'express'

const govukFrontendDist = path.join(path.dirname(require.resolve('govuk-frontend/package.json')), 'dist')

// GOV.UK Frontend's fonts, images, styles and scripts, served from the
// package as it is.
export default function setUpStaticResources(): Router {
  const router = express.Router()

  router.use('/assets', express.static(path.join(govukFrontendDist, 'govuk', 'assets')))

  for (const file of ['govuk-frontend.min.css', 'govuk-frontend.min.js']) {
    router.get(`/assets/${file}`, (req, res) => {
      res.sendFile(path.join(govukFrontendDist, 'govuk', file))
    })
  }

  return router
}
