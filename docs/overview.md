# Overview

How Find funding is put together: what it does, how a page is served, the journey a business takes, and where the funding schemes come from.

If TypeScript or Node.js is new to you, read [TypeScript and Node.js for Java developers](typescript-for-java-developers.md) alongside this.

## What it is for

A business answers a few questions and is shown the funding it could apply for: loans, grants and equity investment. It can shortlist schemes and email itself a link to its results.

It is a proof of concept for GOV.UK Business, behind a shared password, or an access link for someone taking part in research. It is a way to test the idea with businesses, not a live service.

```mermaid
flowchart LR
    business([A business]) --> website["Find funding<br/>this repository"]
    website --> companies["Companies House<br/>company search"]
    website --> postcodes["postcodes.io<br/>the area for a postcode"]
    website --> api["Funding data API<br/>the schemes"]
    website --> redis[("Redis<br/>answers")]
    website --> notify["GOV.UK Notify<br/>email a link"]
    website -. "if switched on" .-> ai["An AI model<br/>reads a description"]
```

The website holds no data of its own. Answers are kept in Redis for a day, and the schemes come from the [funding data API](https://github.com/govuk-business/bus-finding-funding-api).

## The parts

| Part | What it is |
| ---- | ---------- |
| Language | TypeScript, compiled to JavaScript |
| Runs on | Node.js 26 |
| Web framework | Express 5 |
| Pages | Nunjucks templates, built from [GOV.UK Frontend](https://design-system.service.gov.uk/) components |
| Answers | Redis, or memory on a laptop |
| Tests | Node.js's own test runner |
| Hosting | Heroku, then the GOV.UK Business platform on AWS |

There are seven libraries the website runs on: Express, Nunjucks, GOV.UK Frontend, a Redis client, the client for the AI model, the HMPPS monitoring package for the health checks, and helmet for the security headers. Everything else is written here or comes with Node.js.

## How it starts

`server.ts` is the whole of it:

1. `loadConfig()` in `server/config.ts` reads every setting from environment variables.
2. `createServices(config)` in `server/services/index.ts` decides which version of each outside service to use: the real one, a made-up one, or one that fails with a clear message.
3. `createApp(config, services)` builds the Express application: the order a request passes through, and the routes.
4. It listens on a port.

A test does steps 2 to 4 itself, with made-up services. That is why `createApp` takes the services as an argument and does not make them.

## How a request passes through

Every request goes through the same steps, in the order they are written in `createApp` in `server/app.ts`. Each step has its own `setUp*.ts` file in `server/middleware`, as in the Funding admin.

| Order | Step | Where |
| ----- | ---- | ----- |
| 1 | Write one line to the request log when the response is finished | `server/middleware/setUpRequestLog.ts` |
| 2 | Add the security headers, and the header that keeps the site out of search results. Answer `/robots.txt`, before the HTTPS redirect and the password, so search engines are always told to stay away | `server/middleware/setUpWebSecurity.ts` |
| 3 | `/health`, `/ping` and `/info`, before the HTTPS redirect and the password, because Kubernetes checks them over plain HTTP | `server/middleware/setUpHealthChecks.ts` |
| 4 | In production, send plain HTTP to HTTPS | `server/middleware/setUpHttpsRedirect.ts` |
| 5 | Ask for the shared password, unless the path is an open one or the visitor signed in with an access link | `server/middleware/setUpSitePassword.ts` |
| 6 | Serve GOV.UK Frontend's styles, scripts, fonts and images from `/assets` | `server/middleware/setUpStaticResources.ts` |
| 7 | Limit how many requests one visitor can make in a minute. Off without the password | `server/middleware/setUpVisitorLimits.ts` |
| 8 | The start page | `server/routes/index.ts` |
| 9 | The pages for access links | `server/routes/access/routes.ts` |
| 10 | The question pages | `server/routes/journey/routes.ts` |
| 11 | The pages for describing a business, if the AI step is available | `server/routes/describe/routes.ts` |
| 12 | Results, shortlist and the emailed link | `server/routes/funding/routes.ts` |
| 13 | Anything not matched: the "Page not found" page | `server/app.ts` |
| 14 | Any error: the "Sorry, there is a problem" page | `server/errorHandler.ts` |

Steps 10 to 12 each load the visitor's answers before their own pages, and only for their own pages. That is why the start page and `/health` work without Redis.

A form page works the same way every time:

```mermaid
sequenceDiagram
    participant B as Browser
    participant R as Route
    participant S as Session
    participant T as Template
    B->>R: GET /business-name
    R->>S: read the answers so far
    R->>T: render the form, with any answer already given
    T-->>B: the page
    B->>R: POST /business-name
    R->>R: check what was sent
    alt it is wrong
        R->>T: render the form again, with the error
        T-->>B: status 400, the page
    else it is right
        R->>S: save the answer
        R-->>B: redirect to the next page
    end
```

## The journey

There are two ways in. Both end at the same results.

```mermaid
flowchart TD
    start([Start page]) --> name[Company name]
    start -. "or" .-> describe["Describe your business<br/>in your own words"]
    name --> select[Choose the company] --> confirm[Confirm it] --> address[Use its registered address?]
    address -- yes --> area[Confirm the area]
    address -- no --> postcode[Enter a postcode] --> area
    describe --> followUp[Up to 3 follow-up questions] --> postcode
    area --> questions["Sector, purpose, amount,<br/>timing, match funding"]
    questions --> check[Check your answers] --> results[Funding schemes]
    results --> shortlist[Shortlist]
    results --> email[Email a link to the results]
```

When `START_CHOICE` is `true`, "Start now" leads to a page that asks "How do you want to tell us about your business?", and the start page no longer has the link to the description route. The two routes are then equal choices. Each choice is written to the log as `How to start: questions` or `How to start: describe`, so they can be counted. The page is in `server/routes/start.ts`, with the `/start` routes.

Some questions only apply to some businesses. A business that wants funding for premises is asked where they are, and one that cannot match funding is asked about equity.

### One rule decides the next page

The order of the pages is a list, `STEPS`, in `server/routes/journey/steps.ts`. Each step says when it applies and whether it has been answered.

**The next page is always the first step that applies and has not been answered.** If there is none, it is the check answers page.

Everything else follows from that rule:

- A **Change** link on the check answers page goes to a question, and the visitor comes straight back afterwards, because every other question is still answered.
- Changing an answer can make a question apply that did not before. It is then the first unanswered step, so the visitor is taken to it.
- A page cannot be visited until every earlier question that applies has been answered. Typing its address redirects to the next page.
- An answer to a question that no longer applies is deleted when the answers are saved.

The seven questions answered by choosing from a list share one template and one route. Each is an entry in `QUESTIONS` in `server/routes/journey/questions.ts`, with its wording, options and error messages. To add one, add an entry there and a step in `STEPS`.

## Answers

Everything a visitor has told us is one object, `Answers`, defined in `server/routes/journey/answers.ts`. A route reads it as `req.session.answers` and saves a new one with `req.session.save(...)`.

- **In the browser** there is one cookie, holding a random identifier and a signature. It holds no answers.
- **In Redis** the answers are kept under that identifier for 24 hours from the last time they were read.
- **On a laptop without Redis** they are kept in memory, and lost when the website restarts.

The start page's links go to `/start` and `/start/describe`. These delete the answers and the cookie with `req.session.clear()` before the first question, so someone who starts again in the same browser, or the next person to use it, does not see earlier answers.

Keep `Answers` small. Store the value of an option, not its label.

The emailed link is different. It carries the answers inside the link itself, encrypted, so that it works after the 24 hours. It lasts 30 days. The visitor's own description of their business is left out of it.

## Where the schemes come from

`server/data/funding/source.ts` has two sources behind one interface:

- **A file**, `data/funding-schemes.json`, with 11 made-up schemes. Used when `FUNDING_API_URL` is not set, and in the tests.
- **The funding data API**, when `FUNDING_API_URL` is set. The website sends `FUNDING_API_TOKEN` with each request.

Whichever it is, the schemes are checked by the same code, `checkFunding` in `server/data/funding/schemes.ts`, before they are used.

The website keeps a copy of the schemes from the API for 5 minutes. If the API cannot be read after that, it carries on with the copy it has and writes a warning to the log. If it has no copy, the results page fails. The API is first called when someone reaches the results page, not when the website starts.

### Which schemes are shown

The rules are in `server/routes/funding/match.ts`, and nowhere else.

A scheme is **shown** if all of these are true:

- it is open, and its closing date has not passed
- it covers the area the business is in, or the area of the premises it wants funding for
- it is not equity investment, unless the business said it would consider that

A scheme that is shown is **most relevant** if all of these are true as well. Otherwise it is a possible fit.

- its amounts overlap what the business wants
- its sectors and purposes overlap the business's, or it has none
- it does not need match funding from a business that cannot provide it

Local schemes come first, then regional, then national.

## Outside services

Each has an interface, and three versions behind it. `createServices` in `server/services/index.ts` chooses between them.

| Service | Used for | Setting | On a laptop without it | In production without it |
| ------- | -------- | ------- | ---------------------- | ------------------------ |
| Companies House | Finding the company | `COMPANIES_HOUSE_API_KEY` | Three made-up companies. Search for `example` | The company pages fail |
| postcodes.io | The area for a postcode | None | The real service, always | The real service |
| Funding data API | The schemes | `FUNDING_API_URL`, `FUNDING_API_TOKEN` | The made-up schemes | The made-up schemes, with a warning on the page |
| Redis | Answers | `REDIS_URL` | Memory | The question pages fail |
| GOV.UK Notify | Emailing a link | `NOTIFY_API_KEY` and two others | The link is printed in the terminal | The email page says it cannot send |
| An AI model | Reading a description | `ANTHROPIC_API_KEY` | A stand-in that looks for key words | That way in is not offered |

"Production" means the environment variable `NODE_ENV` is `production`. The [README](../README.md#settings) lists every setting.

No test calls a real outside service.

## Describing a business in your own words

The second way in lets a business write a few sentences in place of answering each question. An AI model reads them and fills in the answers it can. It may ask up to three follow-up questions.

The model only fills in answers. It does not choose schemes: the same rules in `server/routes/funding/match.ts` do that, from the same answers.

- **What it returns is checked** by the same code that checks the question pages, so it cannot give an answer a person could not.
- **If it fails**, or is switched off, the business is taken to the ordinary questions. Nothing is lost.
- **What the business typed is never written to the logs.**

The [README](../README.md#describing-your-business-in-your-own-words) covers this in full, including how it is tested against a set of made-up descriptions.

## Tests

`npm test` runs 187 tests in about 5 seconds.

- Each test file starts the real website on a spare port, with made-up services, and uses it over HTTP. `startServer` and `Browser` in `test/helpers.ts` do this.
- The rules, such as matching and the order of the journey, are also tested directly, because they are in their own files and not in the routes.
- Two tests need a real Redis and are skipped without one. GitHub Actions runs them.

## Build and deployment

GitHub Actions checks the code against the HMPPS rules, checks the types, builds and runs the tests on every pull request. It also builds the container image, starts it and checks it is healthy.

A merge to `main` deploys to Heroku once the tests and the container check pass. The deploy script builds the container image from the `Dockerfile`, pushes it to Heroku and releases it, the same way as the Funding admin. It waits for the new version, checks that `/health` is `UP` and comes from the commit that was deployed, and goes back to the previous version if the check fails.

The [README](../README.md#deploy-to-heroku) has the detail.

## Rules to keep to

- **Keep rules out of routes.** A route reads the request, calls a function and renders a page. The rules for the journey and for matching are in their own files, where they can be tested and moved.
- **Never log what a visitor typed.** An error's message can quote it. Only an error written to be logged, a `LoggableError`, has its message written. See `server/utils/loggable.ts`. Write to the logs with `log` from `logger.ts`, not `console`, so every line carries the request's identifier and is JSON in production. Never log an address as sent, a query string or an IP address.
- **Do not let the browser keep answers.** Any route that uses the session is sent with `Cache-Control: no-store`, and its page asks the service again if the browser shows its own copy on Back. A box where a visitor types freely, and the company name box on the first question, have `autocomplete: "off"`, so the browser does not put the text back. Put a new page that shows answers behind the session, and it gets the first two.
- **Read settings in one place**, `server/config.ts`.
- **Give every outside service an interface**, with a real version, a made-up one, and one that fails clearly.
- **Give every script written into a page the nonce**: `<script nonce="{{ cspNonce }}">`. The content security policy blocks any script without it, and any `style` attribute or event handler such as `onclick`. See "Security headers" in the README.
- **Use GOV.UK Frontend components** for pages, and follow the [GOV.UK Design System](https://design-system.service.gov.uk/) patterns: an error summary on every form, and "Error:" at the start of the page title when there is one.

## Things that catch people out

- **Running the code does not check its types.** `npm run dev` and `npm test` do not. `npm run typecheck` does.
- **The check answers page has no form.** Its button is a link to the results.
- **The postcode pages need the internet**, even on a laptop, because they always use the real service.
- **Answers are lost on a laptop every time you save a file**, unless you set `REDIS_URL` and `SESSION_SECRET`.
- **In production, a missing setting does not always stop the website.** Without `SITE_PASSWORD` every page returns 503, and the health check reports `DOWN`. Without `REDIS_URL` the health check still passes, and the question pages fail. Without `FUNDING_API_URL` the made-up schemes are shown.
