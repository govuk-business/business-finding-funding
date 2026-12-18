import path from 'node:path'
import type express from 'express'
import nunjucks from 'nunjucks'

// The build copies server/views into dist/server/views, so this works for
// both.
const viewsDir = path.join(__dirname, '..', 'views')
const govukFrontendDist = path.join(path.dirname(require.resolve('govuk-frontend/package.json')), 'dist')

export default function nunjucksSetup(app: express.Express, production: boolean): void {
  app.set('view engine', 'njk')

  nunjucks.configure([viewsDir, govukFrontendDist], {
    autoescape: true,
    express: app,
    noCache: !production,
  })
}
