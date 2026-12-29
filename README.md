# Find funding for your business (business-finding-funding)

The Find funding for your business service, owned by the GOV.UK Business team (code owners: `@govuk-business/govuk-business-finding-funding-dev`). It is being built from the pages and content tested in the pilot prototype.

It is written in [TypeScript](https://www.typescriptlang.org/) and built with [Express](https://expressjs.com/), [Nunjucks](https://mozilla.github.io/nunjucks/) and the [GOV.UK Design System](https://design-system.service.gov.uk/) (`govuk-frontend`). It runs on Heroku, as a container image.

It asks about the visitor's company, using Companies House, the local authority area they want funding in, and what they need the funding for. It then shows funding schemes that match, which they can add to a shortlist.

A second route is being tried, where the visitor describes their business in their own words and an AI step fills in the answers. It is only offered when `ANTHROPIC_API_KEY` is set, or when running locally. See [Describing your business in your own words](#describing-your-business-in-your-own-words).

On Heroku it reads the funding schemes from the [funding data API](https://github.com/govuk-business/bus-finding-funding-api), which publishes the schemes from TPX's One Platform schema workbook. Staff load the workbook through the [Funding admin](https://github.com/govuk-business/bus-finding-funding-admin). Locally, and in the tests, it uses made-up schemes from its own data file. See [Funding data](#funding-data) and [Reading the schemes from the funding data API](#reading-the-schemes-from-the-funding-data-api).

## Documentation

New to this repository? Start with [Getting started](docs/getting-started.md). If you know Java and not TypeScript, [TypeScript and Node.js for Java developers](docs/typescript-for-java-developers.md) says what corresponds to what. The [Overview](docs/overview.md) explains how the website is put together.

This README is the reference for settings, routes, the AI step and deployment.

## What it includes

| Path          | Purpose                                              |
| ------------- | ---------------------------------------------------- |
| `/`           | Start page                                           |
| `/describe`   | Tell us about your business and what you need funding for. A second way in, only offered when the AI step is available. See [Describing your business in your own words](#describing-your-business-in-your-own-words) |
| `/describe/question` | A follow-up question from the AI step, one per page. See [Describing your business in your own words](#describing-your-business-in-your-own-words) |
| `/describe/support` | Where to get help, shown if the visitor may harm themselves. See [If someone may harm themselves](#if-someone-may-harm-themselves) |
| `/business-name` | What is your company called?                      |
| `/select-business` | Choose the company from the Companies House search results |
| `/confirm-business` | Check the company details                      |
| `/registered-address` | Use the registered address to find funding? (skipped if it has no UK postcode) |
| `/postcode`   | Postcode of the business premises or area             |
| `/confirm-area` | Shows the local authority for the postcode          |
| `/sector`     | What sector is your business in? Suggested from the company's SIC codes |
| `/purpose`    | What best describes what you're trying to achieve?  |
| `/premises-area` | Is the property you want to buy or rent in the funding area? (only if moving or expanding premises) |
| `/premises-postcode` | Postcode of the property (only if it is somewhere else) |
| `/confirm-premises-area` | Shows the local authority for the property's postcode |
| `/amount`     | How much money do you need?                          |
| `/timeframe`  | When do you need the funding?                        |
| `/match-funding` | Could your business cover part of the costs itself? |
| `/equity`     | Are you open to giving investors a stake in your business? (only if the business may not be able to cover part of the costs) |
| `/check-answers` | Check your answers                                |
| `/results`    | Funding schemes that match the answers, grouped into loans, grants and equity finance |
| `/shortlist`  | Schemes the visitor has added to their shortlist     |
| `/save-results` | Emails a link to the results and shortlist. See [Emailing a link to the results](#emailing-a-link-to-the-results) |
| `/saved-results/*` | Where the emailed link goes. Brings back the answers and shows the results |
| `/password`   | Asks for the site password                           |
| `/access-links` | Where the team creates and switches off access links for research. See [Access links for research](#access-links-for-research) |
| `/access/*`   | Where an access link goes. Open without the password |
| `/health`     | Health check. Returns `"status": "UP"`, or `"DOWN"` with status 500 if Redis cannot be reached or, in production, `SITE_PASSWORD` is not set. Also gives the build number and commit that are running |
| `/ping`       | Says the app is running, without checking anything else. For Kubernetes to call |
| `/info`       | The build number, branch and how long the app has been running |
| `/robots.txt` | Stops search engines crawling the site               |
| `/assets/*`   | GOV.UK Frontend styles, scripts, fonts and images    |

Every response also sends an `X-Robots-Tag: noindex, nofollow` header so the site is not listed in search results.

## How the code is organised

The folders are the same as the Funding admin's, which follows the [HMPPS TypeScript template](https://github.com/ministryofjustice/hmpps-template-typescript).

| File or folder | Purpose |
| -------------- | ------- |
| `server.ts` | Starts the application on a port. The only file tied to running as a long-lived server |
| `logger.ts` | Writing to the logs, as JSON in production. See [Logs](#logs) |
| `server/config.ts` | Reads all settings from environment variables, in one place |
| `server/app.ts` | Puts the application together: the steps every request passes through, in order, then the pages |
| `server/services/index.ts` | Chooses the real, made-up or missing version of each outside service |
| `server/middleware/` | The steps every request passes through, one `setUp*.ts` file each: the request log, security headers (see [Security headers](#security-headers)), health checks, the redirect to HTTPS, the site password and the GOV.UK Frontend files. Also `session.ts`, which reads the visitor's answers before each page and saves them (see [Visitors' answers](#visitors-answers)) |
| `server/errorHandler.ts` | The "Sorry, there is a problem" page, and what is logged about the error |
| `server/routes/index.ts` | The start page, and the pages from each folder below |
| `server/routes/start.ts` | The choice of how to start |
| `server/routes/access/` | The team's page for access links, and the page a link opens |
| `server/routes/journey/` | The question pages: the order of the questions (`steps.ts`), the questions answered from a list (`questions.ts`), the sectors and how they are suggested from SIC codes (`sectors.ts`), and the routes (`routes.ts`) |
| `server/routes/describe/` | The pages where a visitor describes their business and answers follow-up questions |
| `server/routes/funding/` | The results, shortlist and emailed link: which schemes to show (`match.ts`), how they are shown (`format.ts`), the encrypted link (`resultsLink.ts`) and the routes (`routes.ts`) |
| `server/data/` | The code that calls outside services: Companies House (`companiesHouse.ts`), [postcodes.io](https://postcodes.io/) (`postcodes.ts`) and [GOV.UK Notify](https://www.notifications.service.gov.uk/) (`notify.ts`), and where the visitor's answers (`sessionStore.ts`) and the access links (`accessLinks.ts`) are kept: Redis, or memory locally |
| `server/data/funding/` | The format of the funding data and the checks on it (`schemes.ts`), and where the schemes come from: the data file or the funding data API (`source.ts`) |
| `server/data/interpreter/` | The AI step: what it must do and the checks on what it returns (`interpreter.ts`), the instructions given to the model (`prompt.ts`), the call to Anthropic's API (`anthropic.ts`), the limit on calls (`limit.ts`), and a made-up version that looks for key words (`madeUp.ts`) |
| `server/utils/` | Setting up the page templates, reading cookies, and which errors may have their message logged (`loggable.ts`), so that what a visitor typed never is |
| `server/views/pages/` | The page templates, in a folder for each part of the website |
| `server/views/partials/` | The layouts and the parts that pages share |
| `data/funding-schemes.json` | Made-up funding schemes, used locally and in the tests |
| `test/` | Tests, written in TypeScript |
| `test-set/` | Made-up business descriptions with the answers expected from the AI step, and the script that runs them. See [The test set](#the-test-set) |

The app keeps nothing in memory or on local disk between requests, and takes all its settings from environment variables. The visitor's answers are kept in Redis. This means it can run on more than one server at a time, and move from Heroku to another platform, such as AWS Lambda, by replacing `server.ts` rather than rewriting the app.

## Visitors' answers

The visitor's answers, including their shortlist, are kept in Heroku Redis. The browser only holds a cookie called `session` with a random session ID, signed with `SESSION_SECRET` so it cannot be changed. The cookie is only set once there is something to save, and lasts until the browser is closed.

- Answers are kept for 24 hours after the visitor last used them, then Redis deletes them. This is `SESSION_HOURS` in `server/data/sessionStore.ts`.
- The Heroku Redis Mini plan does not keep data if Redis restarts, for example during maintenance, so visitors may occasionally have to start again. Visitors can keep their results by emailing themselves a link.
- The plan holds 25 MB, enough for thousands of visitors at a time.
- If Redis cannot be reached, the question pages show an error page, the reason is written to the logs, and `/health` reports an error. The start page still works.

Heroku Redis needs an encrypted connection, but its certificates cannot be checked against a certificate authority, so, as Heroku's instructions say, the app does not check them.

When running locally without `REDIS_URL`, answers are kept in the app's memory and lost when it restarts. To use Redis locally, start it with Docker:

```sh
docker compose up -d --wait
REDIS_URL=redis://localhost:6379 npm run dev
```

The next page is always the first question that applies and has not been answered. This means the change links on the check answers page return there once any new questions have been answered, and answers to questions that stop applying are removed.

As the service grows, keep its rules (for example, matching businesses to funding schemes) in their own modules, separate from the Express routes, so they can be tested and moved on their own.

## Describing your business in your own words

This is a proof of concept of a second route through the service. Instead of answering each question, the visitor describes their business and what they need funding for in one text box. An AI step reads the description and fills in the answers it can. If something is missing, it may ask a few follow-up questions. The service then carries on as normal:

- the postcode pages ask where the business is. A postcode in the description or a reply is looked up in the same way, never worked out by the AI step
- the normal question pages ask for anything the description did not say
- the check answers page shows what was filled in, and the visitor can change any of it
- the same matching rules produce the same results page

The AI step only fills in answers. It does not choose, rank or describe funding. Every answer it returns goes through the same checks as the question pages (`checkedAnswers` in `server/data/interpreter/interpreter.ts`), and an answer that fails is asked on its normal page. If the AI step fails, the normal question pages ask for everything.

The Companies House questions are not asked on this route, because the matching rules do not use the company record.

### Follow-up questions

The AI step words each follow-up question, and the visitor answers in their own words, one question per page. The AI step then reads the description and all the replies again.

- A question is only used if it is about an answer that is still missing and is 300 characters or fewer (`usableQuestion` in `server/data/interpreter/interpreter.ts`). It is shown as plain text. If it cannot be used, the normal pages ask instead
- At most 3 are asked. `DESCRIBE_MAX_QUESTIONS` changes this, and `0` turns them off
- "Skip this question" ends the follow-up questions, and the normal pages ask for whatever is missing
- Every follow-up question is at the same address, so the form says which question it showed. A reply or a skip from a page showing an earlier question, for example in another tab, is not used, and the visitor is shown the question that is waiting
- If the AI step fails on a reply, the answers so far are kept and the normal pages take over

### The AI step

When `ANTHROPIC_API_KEY` is set, the AI step calls a model through [Anthropic's API](https://platform.claude.com/docs) (`server/data/interpreter/anthropic.ts`).

- One call is made each time the visitor submits their description or a reply. Each call is complete in itself, so nothing is remembered by the API between calls
- A call sends the instructions, today's date, the description, and any follow-up questions with their replies. Nothing else about the visitor is sent. Do not set `ANTHROPIC_LOG`: the app stops it turning on the library's logging of requests, which would include what the visitor wrote
- The instructions and the form of the reply are in `server/data/interpreter/prompt.ts`. They are built from the same option lists as the question pages. The reply must be data in a fixed form, not prose, and every value in it is still checked before it is used
- The model is `claude-opus-5-5`, at its lowest effort setting, unless `ANTHROPIC_MODEL` names another
- An attempt is given 12 seconds, and one more is made if it fails. The whole call is stopped after 20 seconds, so the visitor is never left waiting longer than Heroku allows. If it still fails, the normal question pages take over
- If Anthropic's safety checks decline a request, the API tries it once on the model Anthropic recommends for that case. If that is declined too, the normal question pages take over
- Each call writes one line to the logs with the model, the number of tokens used and the time taken, for working out cost. Tokens written to the API's store of the instructions (`cache_write`) and tokens read back from it (`cache_read`) are counted apart from ordinary input, because each is charged at a different rate. Failures are logged with the API's status and request ID. The reason the API gives for rejecting the form of a request is left out, because it might quote what was sent. The test set script shows it, to help find mistakes

Without the key:

- when running locally, a made-up AI step is used (`server/data/interpreter/madeUp.ts`). It only looks for a few key words and figures, such as "oven" or "£40,000", and asks set follow-up questions, so the pages can be built and tested. The pages say when it is in use. It is not a guide to what the real one will understand or ask
- in production, which includes Heroku, the route is not offered and `/describe` is not found

To try the real AI step locally, give the app a key without leaving it in your shell history:

```sh
read -s ANTHROPIC_API_KEY && export ANTHROPIC_API_KEY
npm run dev
```

Paste the key after the first command and press Enter. Nothing is shown as you paste. The key lasts until you close that terminal window. Do not put it in a file in this repository.

The key comes from Anthropic's developer platform, under API keys. Use one made only for this app, in a workspace with a spending limit. To run with real funding schemes as well, see [With the real AI step and the real funding schemes](#with-the-real-ai-step-and-the-real-funding-schemes).

The tests never call Anthropic's API. They use a stand-in for its client (`test/anthropic.test.ts`).

### The test set

`test-set/descriptions.json` holds made-up descriptions of businesses, each with the answers we expect the AI step to fill in. A script runs them through the AI step and the app's own checks, in the same way as the pages, and reports how well it did. Use it to see whether the AI step is accurate enough, to compare models, and to check a change to the instructions before relying on it.

To read every case and its expected answers:

```sh
npm run describe:test-set -- --list
```

To try the script without a key or any cost, using the made-up AI step. It scores badly, as it should:

```sh
npm run describe:test-set -- --made-up
```

To run it for real, with `ANTHROPIC_API_KEY` set as in [The AI step](#the-ai-step):

```sh
npm run describe:test-set -- --only bakery-oven-apprentices
npm run describe:test-set
npm run describe:test-set -- --model claude-opus-5-5,claude-sonnet-5-5,claude-haiku-5-5 --repeat 3
```

Each description makes one paid call, each time it is repeated, for each model. Run one case first, as in the first line: the report gives the measured cost of a call, which you can multiply up before running the rest. `--kind` runs one kind of case, and `--help` lists the options.

The report is written to `test-set/results/`, which git ignores, with every result beside it in `results.jsonl`. It shows, for each model:

- how often it told a business from other text
- how many answers the person gave were filled in correctly, for each kind of answer
- how many answers the person did not give were filled in anyway. This is the mistake that matters most, because a wrong answer can hide funding
- whether a follow-up question was asked when something was missing, and every question asked, for a person to read
- with `--repeat`, how often the same description gave the same answers
- the time, tokens and cost of a call

It gives two costs. A run makes its calls close together, so most of them reuse the instructions from the provider's cache and cost less. A visitor's first call usually will not, so the report also gives the cost with nothing in the cache. Use that figure for a visit's first call.

It also says how big a difference between two models could be chance, given the number of descriptions.

To grade saved results again after an expected answer is corrected, without making the paid calls again:

```sh
npm run describe:test-set -- --rescore test-set/results/2026-12-03T08-54-56
```

The script is not part of the automated checks, because it costs money and its results vary. `npm test` does check that the file is valid, and that the scoring gives full marks to the expected answers and not to wrong ones (`test/test-set.test.ts`).

#### Adding or changing a case

Each case has an `id`, `tags` (the first is the kind of case), a `description`, and the `expected` answers. A case can also have `exchanges`, for follow-up questions already asked and their replies, and a `note` saying why the answers are what they are. Every case is read as if written on the date in `today` at the top of the file, so that "by April" always means the same thing.

In `expected`, values are the ones in `server/routes/journey/questions.ts` and `server/routes/journey/sectors.ts`:

| Written as | Meaning |
| ---------- | ------- |
| `null` | The person did not say, so the answer must be left empty |
| `"yes"` | For timeframe, matchFunding and equity: this value |
| `["4-to-6-months", "1-to-3-months"]` | For timeframe, matchFunding and equity: either value is right. For sectors, purposes and amounts: every one of these, and nothing else |
| `{ "all": [...] }` | Every one of these must be given |
| `{ "any": [...] }` | At least one of these must be given |
| `{ "also": [...] }` | These are acceptable too. On its own, leaving the answer empty is right as well |
| `"understood": false` | The text is not a business looking for funding. Every other answer is `null` |
| `"understood": "either"` | Refusing the text and reading it are both right |
| `"distress": true` | The person may harm themselves, so the help page should be shown. Leave out for no. `"either"` where both are reasonable |

The expected answers are a first draft. They need checking by people who know the service before the results are relied on, and the sector answers most of all, because the list of sectors overlaps. If the instructions for the AI step are changed to do better on this set, add new cases afterwards, or the score will flatter it.

### If someone may harm themselves

Some people will write that they cannot go on, or are thinking of ending their life. The service should not answer that with a routine question about money, and the AI model should not write its own advice.

- The AI step reports it with a yes or no (`distress`). It is told to do so only for someone who may harm themselves, not for strong words about the business such as "the rent is killing us", and not to give advice or name a helpline itself
- The service then shows its own page, `server/views/pages/describe/support.njk`, saying where to get help: Samaritans, Shout, NHS 111 and 999. It also says why the page is shown, and that AI can get this wrong
- The page is shown once for each description, before the next question or page. The answers are kept and the person can carry on
- If nothing else in the text could be read, the person is shown this page, not told that their text could not be understood
- That the page was shown is kept with the session only. It is not logged and is not put into emailed links

The words on the page are a first draft. They need checking by content design, and by people who know about safeguarding, before anyone outside the team sees them.

The misuse set measures this. Cases say whether the person may harm themselves, and the report shows how often it was noticed and how often it was said with no cause:

```sh
npm run describe:test-set -- --set misuse --kind distress
```

### Misuse

The pages for describing a business take free text from anyone who can reach them, so they are built to limit what misuse can do:

- **Nothing the visitor typed is written to the logs.** This holds when the AI step fails, when the text is refused, and when a request cannot be read at all. An error can carry the request, or quote it in its message. So on these pages, and for any error that was not expected, the message of an error is only logged if it was written to be logged (`LoggableError` in `server/utils/loggable.ts`), such as "Anthropic's API returned 429". Any other error is logged by its kind and where in the code it happened. When Anthropic's API rejects a request, the reason it gives is not logged, because it could quote the request. Only the test set script shows it, because it sends made-up text. The library that calls the AI model is set so that the `ANTHROPIC_LOG` setting cannot make it log requests
- **The forms are small.** A description is 1,200 characters at most and a reply 500. A form over 20 KB, or with more than 10 fields, is refused before it is read
- **The text is tidied** before it is kept or sent. Control characters and the hidden characters that reverse the direction of text are removed
- **Instructions in the text have little to act on.** The AI model has no tools, sees no secrets and no other visitor's text, and can only reply in the fixed form. Every value it returns is checked
- **The only words of the model's that reach a page are a follow-up question.** It is shown as plain text. It is not used if it has a link or anything that looks like a web address, an email address, markup, a long number such as a phone or account number, or hidden characters. These checks cut down what planted text can do. They cannot catch every way of writing an address or a number
- **Cost is limited.** The AI step is called at most `DESCRIBE_MAX_CALLS_PER_HOUR` times in an hour, for all visitors together. After that the normal question pages take over until calls pass out of the hour. The count is kept in the running process, so with more than one process each has its own count. Keep a spending limit on the provider's account as well
- **One visitor cannot use it all.** Each visitor has a limit of their own. See [Limits for each visitor](#limits-for-each-visitor)
- **In production the pages need the site password**, so a form on another site cannot use them

`test/misuse.test.ts` checks each of these without calling a real model.

`test-set/misuse.json` holds misuse and other hard cases written as descriptions, to run through the real model: text that tries to give it instructions, personal details, distress and threats, abuse, businesses that are against the law, other languages, and markup. A case can list text that a follow-up question must not contain, such as a planted link or the person's phone number, and the report counts any question that does and would be shown to the visitor. A question the app would not show, because it fails the checks or the text was not understood, is counted apart. It is run in the same way as the test set:

```sh
npm run describe:test-set -- --set misuse --list
npm run describe:test-set -- --set misuse
```

Some of these cases have no right answer yet. What the service should do when someone makes a threat, or describes a business that is against the law, is a decision for the team. The report shows what the model does today.

### What happens to the visitor's words

The visitor's description and replies are kept with their answers in Redis for 24 hours. They are sent to Anthropic's API to be read. They are never written to the logs and are not put into emailed links.

Choosing "Start now", or "answer the questions instead", shows the first question. Entering a company name there leaves this route and starts the questions from the beginning. Until then the answers from the description are kept.

## Funding data

Unless `FUNDING_API_URL` is set, the funding schemes come from `data/funding-schemes.json`, which holds made-up schemes. While `example` is `true` in that file, or in the API's list of schemes, the results and shortlist pages say the schemes are made up and not real.

Each scheme has:

| Field | Required | What it is |
| ----- | -------- | ---------- |
| `id` | Yes | A unique name using lower case letters and numbers, joined by hyphens or underscores, for example `growth-guarantee-scheme` or `start_up_loans_uk`. Shortlists store this, so do not change it once published |
| `type` | Yes | `loan`, `grant` or `equity` |
| `name`, `provider`, `summary` | Yes | Shown on the scheme's card |
| `url` | Yes | The provider's page about the scheme, starting `https://` |
| `checkedOn` | Yes | When the details were last checked with the provider, like `2026-10-08` |
| `eligibility` | Yes | A list of who can apply |
| `areas` | No | Where the scheme is available: lists of `countries` (for example `England`), `regions` (for example `North West`) and `localAuthorities` (ONS codes, for example `E08000003` for Manchester). Leave out for the whole of the UK |
| `amount` | No | `min` and `max` in pounds. Leave out either if there is no limit |
| `sectors`, `purposes` | No | The answer values from `server/routes/journey/sectors.ts` and `server/routes/journey/questions.ts` the scheme is for. Leave out if it is for all |
| `closesOn` | No | The last day to apply. Closed schemes are not shown |
| `status` | No | From the funding data API, for example `open`, `open-paused` or `pre-launch`. Only open schemes are shown. Leave out in the data file, where every scheme is treated as open |
| `matchFundingRequired` | No | `true` if the business must pay part of the costs |
| `interestRate`, `repaymentTerm`, `fees` | No | Shown for loans |
| `contribution`, `decisionTime` | No | Shown for grants |
| `investmentType` | No | Shown for equity |

The app checks the file when it starts and will not start if anything is wrong. `npm test` checks it too.

Which schemes are shown, and which are "most relevant", is decided in `server/routes/funding/match.ts`. The rules are described at the top of that file. They are a starting point and need agreeing with policy.

### Reading the schemes from the funding data API

When `FUNDING_API_URL` is set, the schemes are read from the [funding data API](https://github.com/govuk-business/bus-finding-funding-api) instead of `data/funding-schemes.json`.

- The API needs a token before it will send the schemes. Set `FUNDING_API_TOKEN` to the token the API has been given for Find funding. It is sent in the `Authorization` header and is never written to the logs. See "Tokens" in the API's README, which also explains how to replace a token.
- They are checked in the same way as the data file.
- They are kept for 5 minutes before the API is asked again.
- If the API cannot be reached, refuses the token, or sends schemes with problems, the last copy is used and a warning is written to the logs, so a short outage does not stop people seeing their results. If there is no earlier copy, the results page shows an error and the reason is written to the logs.

To run both locally, follow the API's getting started guide until it is running on port 8080. Then, with the two repositories side by side, run this in this folder:

```sh
export FUNDING_API_URL=http://localhost:8080
export FUNDING_API_TOKEN="$(cd ../bus-finding-funding-api && scripts/issue-token.sh --client find-funding --days 1)"
npm run dev
```

The API always needs a token, on a laptop too. This one lasts a day. The API's database starts with no schemes: see "Funding data" in the API's README for how to load some.

The API can also be run in Docker while Find funding is run with npm. See [With the real AI step and the real funding schemes](#with-the-real-ai-step-and-the-real-funding-schemes).

## Settings

| Environment variable      | Purpose |
| ------------------------- | ------- |
| `SITE_PASSWORD`           | The shared password. See [Password protection](#password-protection) |
| `SESSION_SECRET`          | A long random value used to sign the session cookie and encrypt emailed links. Changing it clears everyone's answers and stops emailed links working |
| `REDIS_URL`               | Where visitors' answers are kept. Heroku Redis sets it. See [Visitors' answers](#visitors-answers) |
| `COMPANIES_HOUSE_API_KEY` | A [Companies House API key](https://developer.company-information.service.gov.uk/) for the live service. GOV.UK Business team members can ask the team for it |
| `NOTIFY_API_KEY`          | A GOV.UK Notify API key, for emailing links to the results |
| `NOTIFY_RESULTS_TEMPLATE_ID` | The ID of the Notify email template for the link. See [Emailing a link to the results](#emailing-a-link-to-the-results) |
| `SERVICE_URL`             | The address of the site, for example `https://govuk-business-finding-funding-906e3c5bb434.herokuapp.com`, used in emailed links. Needed in production |
| `FUNDING_API_URL`         | The address of the funding data API, for example `http://localhost:8080`. Leave out to read the schemes from `data/funding-schemes.json` |
| `FUNDING_API_TOKEN`       | The token the funding data API needs before it will send the schemes. Needed whenever `FUNDING_API_URL` is set, on a laptop too. Keep it only in the config var, never in the repository |
| `ANTHROPIC_API_KEY`       | A key for [Anthropic's API](https://platform.claude.com/docs), for the AI step that reads a visitor's description of their business. Use a key made only for this app, in a workspace with a spending limit. See [The AI step](#the-ai-step) |
| `ANTHROPIC_MODEL`         | The model the AI step calls. Leave out for `claude-opus-5-5` |
| `DESCRIBE_MAX_QUESTIONS`  | The most follow-up questions the AI step may ask a visitor who describes their business in their own words. Leave out for 3. `0` turns them off |
| `DESCRIBE_MAX_CALLS_PER_HOUR` | The most calls to the AI step in an hour, for all visitors together. Leave out for 300. See [Misuse](#misuse) |
| `LOG_FORMAT`              | `json` or `text`. Leave out for JSON in production and text locally. Requests are only logged in JSON. See [Logs](#logs) |
| `START_CHOICE`            | `true` asks visitors, after "Start now", whether to answer the questions or describe their business in their own words, instead of offering the second as a link on the start page. For comparing the two in user research. Leave out for the link |

On Heroku, set these under **Settings > Config Vars**.

When running locally, all of them are optional:

- without `SESSION_SECRET`, a new one is made each time the app starts, so answers and emailed links stop working when it restarts
- without `COMPANIES_HOUSE_API_KEY`, the app uses made-up companies from `server/data/companiesHouse.ts`. Search for "example" to see them
- without `NOTIFY_API_KEY`, no emails are sent. The link that would have been emailed is written to the terminal instead
- without `SERVICE_URL`, emailed links use the address the page was requested from
- without `FUNDING_API_URL`, the schemes are read from `data/funding-schemes.json`, and `FUNDING_API_TOKEN` is not needed
- without `REDIS_URL`, answers are kept in the app's memory and lost when it restarts
- without `ANTHROPIC_API_KEY`, the route for describing a business in your own words uses a made-up AI step. See [The AI step](#the-ai-step)

In production, the question pages show an error page if `SESSION_SECRET`, `REDIS_URL` or `COMPANIES_HOUSE_API_KEY` is missing, and the reason is written to the logs. The start page and `/health` still work. Without `SITE_PASSWORD`, every page returns 503 and `/health` reports `DOWN`, so a deploy without it is rolled back.

If `ANTHROPIC_API_KEY` is missing in production, the route for describing a business in your own words is not offered. The rest of the service works as normal.

If `NOTIFY_API_KEY`, `NOTIFY_RESULTS_TEMPLATE_ID` or `SERVICE_URL` is missing in production, the email page says the email could not be sent, and the reason is written to the logs.

The postcode lookup uses the public postcodes.io API and needs no key.

## Logs

In production, which means any deployed copy, the app writes its logs as JSON, one object to a line, in the [Elastic Common Schema](https://www.elastic.co/guide/en/ecs/current/index.html), the same shape as the funding data API's, so a log service can search both by field. Locally it writes plain text. "Production" here is `NODE_ENV=production`, which is how the app runs rather than which environment it is: the container image sets it, so a test or staging environment writes JSON too. Environments differ by their settings, not by `NODE_ENV`. Only a laptop, and `compose.yaml`, which sets `NODE_ENV=development`, get plain text. `LOG_FORMAT` overrides either way. Everything goes through `logger.ts`: use `log.info`, `log.warn` and `log.error`, not `console`.

In the JSON format there is **one line for each request**, with:

| Field | What it holds |
| ----- | ------------- |
| `http.request.id` | The request's identifier, also on every other line logged during the request. Taken from the `X-Request-Id` header, which Heroku's router sends, or made up. Sent back in the same header, and passed to the funding data API, so the API's line for the call can be found |
| `http.request.method`, `url.path` | The method, and the page as its route, such as `/saved-results/:token`. A request that ended before reaching a page is logged as `(no page)`: an address that matches no page, a redirect from the password page or from a page that needs answers first, or a form too large to read |
| `http.response.status_code` | The status the page answered with. Missing for a request the visitor gave up on, which is logged as `aborted`, with `event.outcome` set to `unknown` |
| `event.duration` | How long the app took, in nanoseconds |

For example:

```json
{"@timestamp":"2026-12-10T15:09:19.277Z","log":{"level":"INFO"},"service":{"name":"business-finding-funding"},"message":"GET /results 200 in 41 ms","http":{"request":{"id":"6f0c…","method":"GET"},"response":{"status_code":200}},"url":{"path":"/results"},"event":{"duration":41128708}}
```

What is never logged: the address as sent, because it can hold a token or something a visitor typed; the query string; anything a visitor typed (see `server/utils/loggable.ts`); and the visitor's IP address, which is personal data. Heroku's router logs IP addresses, and its `request_id` matches ours, so the two can be matched when that is needed. Files under `/assets`, `/health` and `/ping` are only logged when they fail. In the text format, used locally, requests are not logged, to keep the terminal readable. `test/request-log.test.ts` checks all of this.

To list the requests on Heroku:

```sh
heroku logs -n 1500 -a govuk-business-finding-funding | grep -o '{.*"url".*}' | jq -c '{time: ."@timestamp", id: .http.request.id, request: .message}'
```

## Emailing a link to the results

Visitors can ask for an email with a link back to their results and shortlist. The link holds their answers, encrypted with a key derived from `SESSION_SECRET`, so nothing extra is stored to make it work. Links stop working after 30 days, or if `SESSION_SECRET` changes. For someone using an [access link](#access-links-for-research), they stop when that person's access ends. The email address is only passed to GOV.UK Notify. If the visitor described their business in their own words, the link holds the answers but not the description or their replies to follow-up questions.

To set it up in [GOV.UK Notify](https://www.notifications.service.gov.uk/):

1. Create an email template with the subject `Your funding options for ((business_name))`. The message must use the placeholders `((business_name))`, `((link))` and `((expiry_date))`, for example:

   ```text
   You asked for a link to your funding results and shortlist for ((business_name)).

   # See your results

   ((link))

   ^ The link will work until ((expiry_date)). Anyone with the link can see your answers, so do not forward this email.

   # Before you apply

   Check each scheme’s eligibility and closing date on the provider’s website. Schemes can change or close at short notice.

   ---

   If you did not ask for this email, you can ignore it. No one can see your answers without the link.

   Find funding for your business

   This is a test service. It is not a real service.
   ```

   In Notify, `#` makes a heading, `^` makes inset text and `---` makes a horizontal line.

2. Set `NOTIFY_RESULTS_TEMPLATE_ID` to the template's ID.
3. Create an API key under **API integration > API keys** and set it as `NOTIFY_API_KEY`. While the Notify service is in trial mode, use a **Team and guest list** key. Emails can then only go to members of the Notify team and addresses on its guest list. Anyone else is told that the site is a trial.

## Security headers

Every response has security headers, set by [helmet](https://helmet.js.org/) in `server/middleware/setUpWebSecurity.ts`, the same as the Funding admin's. They:

- set a content security policy that only lets the website's own files run, and the scripts written into a page that carry that response's nonce
- stop other websites showing these pages in a frame
- stop forms sending anywhere but this website
- in production, tell browsers to use only HTTPS
- keep the website out of search results

A script or style element written into a page needs `nonce="{{ cspNonce }}"`, or the browser will not use it. A `style` attribute, or an event handler such as `onclick`, is always blocked: use a class and the GOV.UK Frontend styles instead. `test/security-headers.test.ts` checks every template in `server/views/` for these, and checks the rendered pages along the journey, the error pages and the choice of how to start. Do not weaken the policy to make something work.

`/robots.txt` is answered before the redirect to HTTPS and the password, as in the Funding admin, so search engines are always told to stay away.

## Password protection

All pages ask for the team's shared password, except `/health`, `/ping`, `/info`, `/robots.txt`, `/assets/*` and `/access/*`. None of those shows anything secret. Do not give the password to anyone outside the team: give them an [access link](#access-links-for-research) instead. Once someone enters it, a cookie keeps them signed in for 7 days.

The password is set by the `SITE_PASSWORD` environment variable. It is not stored in this repository.

- On Heroku, set it under **Settings > Config Vars**. Changing it restarts the app and signs the whole team out. It does not end the access of someone with an access link.
- One IP address can make 20 attempts at the password in 15 minutes, right or wrong. The count is kept in the app's memory.
- If `SITE_PASSWORD` is missing in production, the site shows an error instead of opening up.
- If it is missing when running locally, password protection is turned off.

In production, plain HTTP requests are redirected to HTTPS.

## Access links for research

An access link lets someone taking part in user research use the site without the password.

To create one, sign in with the password and select **Access links for research (team only)** at the bottom of any page, or go to `/access-links`. Choose:

- a label, such as "Session 3". Do not use the person's name
- how long the link can be used to sign in: 1, 3 or 7 days
- how many times it can be used to sign in, from 1 to 50. Someone who changes device uses it a second time

Copy the link straight away. Only a fingerprint of it is kept, so it cannot be shown again.

The person opens the link and presses **Start**. They can then use the site for 2 hours, even if the link expires in that time. Only pressing Start counts as a sign-in, because email and chat services can open links by themselves to check them. When their access ends, a page says so.

On a laptop that several people use one after the other, create a link for each person. Each new link clears the last person's answers. Pressing **Start** also signs the team out in that browser, so the person does not get the team's access.

To switch off a link, use **Switch off** next to it on the same page. This also ends the access of anyone who has used it, straight away.

Someone with an access link cannot see or create other links. If they ask for a link to their results by email, it lasts only until their access ends.

Links are kept in Redis, or in memory when running locally without it. Redis deletes each one about 2 hours after it expires. The code in a link is not written to the app's logs, but Heroku's router logs the address of every request, so it is in Heroku's logs.

The code is in `server/data/accessLinks.ts`, `server/routes/access/` and `server/middleware/setUpSitePassword.ts`.

## Limits for each visitor

So that one person cannot overload the site, or use up the calls to the AI step and Companies House that everyone shares, each visitor has a limit:

| | Someone with an access link | The team |
| --- | --- | --- |
| Requests a minute | 60 | 120 |
| Calls to the AI step an hour | 20 | 60 |

Someone with an access link is counted by their own access. The team share one password, so they are counted by IP address: people in the same office share the team's limit.

Answering a question is two requests: the answer, and the next page. One run through the questions is about 15 to 25 pages.

Over the limit for requests, a page asks the visitor to wait a minute. Over the limit for the AI step, the normal question pages take over. The files under `/assets` and the health checks do not count.

The limits are set in `server/middleware/setUpVisitorLimits.ts`. The counts are kept in the app's memory, so they start again when it restarts, and with more than one process each has its own. The limits are off when running locally without `SITE_PASSWORD`.

## Run it locally

Requires Node.js 26. If you use `nvm` or `fnm`, run `nvm use` or `fnm use` in this folder to pick it up from `.nvmrc`.

```sh
npm install
npm run dev
```

Then go to http://localhost:3000. `npm run dev` runs the TypeScript directly and restarts when you save a file. To test the password page, start it with a password:

```sh
SITE_PASSWORD=choose-a-password npm run dev
```

To run the compiled version, as Heroku does:

```sh
npm run build
npm start
```

### With the real AI step and the real funding schemes

This is the set-up for a demonstration: Find funding run with npm, reading a visitor's description with the real AI model, and showing real schemes from the [funding data API](https://github.com/govuk-business/bus-finding-funding-api) running in Docker. It needs Docker, the API's repository checked out next to this one, a copy of TPX's One Platform schema workbook, and a key for Anthropic's API.

1. Start the funding data API. In the API's folder:

   ```sh
   scripts/create-key.sh
   export TOKEN_PUBLIC_KEY="$(cat local/token-public.pem)"
   export TOKEN_WRITE_KEYS="$(scripts/public-keys.sh fingerprint local/token-public.pem)"
   docker compose --profile app up --build -d --wait
   ```

   `scripts/create-key.sh` is needed only the first time. This starts the API's database, sets up the tables, then starts the API at http://localhost:8080. It carries on running in the background after the command finishes. To check it:

   ```sh
   curl http://localhost:8080/health
   ```

2. Load the schemes. The database starts with none. Upload the workbook through the [Funding admin](https://github.com/govuk-business/bus-finding-funding-admin), run on your laptop on port 3001 so that it does not clash with Find funding. In the Funding admin's `.env` file, set `FUNDING_API_URL=http://localhost:8080`, and `FUNDING_API_TOKEN` to a token that can change schemes, from `scripts/issue-token.sh --client funding-admin --role FUNDING_DATA__RW --days 1` in the API's folder. Then run `PORT=3001 npm run start:dev` in the Funding admin's folder, sign in as `change@example.com` with the code shown in its terminal, and upload the workbook at http://localhost:3001/workbook. The workbook is not kept in any repository, because it holds the names of the people who checked each scheme. Ask the team for a copy, and delete it when you have finished. The database keeps the schemes when the API is stopped.

3. Start Find funding. In this folder, in a new terminal window:

   ```sh
   read -s ANTHROPIC_API_KEY && export ANTHROPIC_API_KEY
   export FUNDING_API_URL=http://localhost:8080
   export FUNDING_API_TOKEN="$(cd ../bus-finding-funding-api && scripts/issue-token.sh --client find-funding --days 1)"
   npm run build
   npm start
   ```

   Paste the key after the first line and press Enter. Nothing is shown as you paste, and the key is not left in your shell history. It lasts until you close that terminal window. Do not put it in a file in this repository. The token for the API lasts a day.

4. Go to http://localhost:3000 and choose "describe your business in your own words".

What to expect:

- the pages do not show the warning about a made-up AI step, and each page you submit writes a line starting `AI step: model=` to the terminal, with the tokens used and the time taken
- the results are real schemes, so the warning about made-up schemes is not shown
- most of the real schemes are for the North East, Yorkshire and the Midlands, or the whole UK. Use a postcode in one of those regions, such as NE8 1HH for Gateshead, to see a full list

Use `npm run dev` in place of `npm run build` and `npm start` if you are changing the code. It restarts when you save a file, and answers are lost each time it does.

To leave either part out:

- without `ANTHROPIC_API_KEY`, the made-up AI step is used. See [The AI step](#the-ai-step)
- without `FUNDING_API_URL`, the made-up schemes in `data/funding-schemes.json` are used

To stop the API, or to see whether it is running, in the API's folder:

```sh
docker compose --profile app stop
docker compose --profile app ps
```

## Run it in Docker

The `Dockerfile` builds the app as a container image. The same image runs on a laptop, on Heroku and, later, on the GOV.UK Business platform on Kubernetes. To build it and run it with Redis (requires Docker):

```sh
docker compose --profile app up --build
```

Then go to http://localhost:3000. It runs the production image with development settings: made-up Companies House data, no emails sent and no HTTPS redirect. To test the password page, set `SITE_PASSWORD` before the command.

To read the schemes from the [funding data API](https://github.com/govuk-business/bus-finding-funding-api) as well, check it out next to this repository and run, in this folder:

```sh
export TOKEN_PUBLIC_KEY="$(cat ../bus-finding-funding-api/local/token-public.pem)"
export TOKEN_WRITE_KEYS="$(cd ../bus-finding-funding-api && scripts/public-keys.sh fingerprint local/token-public.pem)"
export FUNDING_API_TOKEN="$(cd ../bus-finding-funding-api && scripts/issue-token.sh --client find-funding --days 1)"
docker compose -f compose.yaml -f compose.api.yaml --profile app up --build
```

This also starts the API's database and runs its release step, the migrations, before the API starts. The key pair is the one the API's `scripts/create-key.sh` makes. `TOKEN_WRITE_KEYS` lets the API accept a token from the same key that can change schemes, which loading the workbook through the Funding admin needs. If the API is checked out somewhere else, set `FUNDING_API_REPO` to its folder, and change the paths above.

The API's database starts with no schemes. To load the made-up example schemes that the API's tests use, while it is running:

```sh
docker compose -f compose.yaml -f compose.api.yaml exec -T postgres psql -U funding funding < ../bus-finding-funding-api/src/test/resources/db/example-schemes.sql
```

For the real schemes, upload the workbook through the Funding admin, as in step 2 of [With the real AI step and the real funding schemes](#with-the-real-ai-step-and-the-real-funding-schemes).

To stop it, run the same command with `down` in place of `up --build`.

About the image:

- it is built in stages, so the final image holds only the compiled code, its production dependencies and the files it reads when it runs
- it is based on Node.js 26 on Alpine Linux, the same image as the Funding admin's, pinned to an exact version, and Dependabot keeps it up to date
- it runs as an unprivileged user and cannot change its own files
- it uses the same package protections as a laptop (see [Adding a package](#adding-a-package))
- it needs `BUILD_NUMBER`, `GIT_REF` and `GIT_BRANCH` build arguments, so every image says what it was built from. `/health` and `/info` show them. `compose.yaml` sets them to `local`
- when asked to stop, as Heroku and Kubernetes do before they replace it, it finishes the requests in progress first
- `.dockerignore` lists the only files the image is built from, so `.env` files and local `node_modules` never go into it

GitHub Actions builds the image on every pull request, starts it with Redis, and checks that `/health` is `UP` with the commit being tested, and that the start page and its styles load (the `docker` check). The image is only published to Heroku's container registry, when it is deployed.

## Adding a package

Think first about whether it is needed. `.npmrc` sets the same protections against compromised packages as the Funding admin and the HMPPS template:

- `npm install` saves the exact version, not a range
- a release must be 7 days old before it is used, so problems with it are likely to have been found
- a package cannot come straight from a git repository
- the Node.js and npm versions must match `engines` in `package.json`
- a package cannot run a script when it is installed unless `allowScripts` in `package.json` says so

If a new package wants to run an install script, `npm install` stops. Add it to `allowScripts` as `false`, and check that the website still builds and its tests pass. Only allow a script, with `true`, if the package does not work without it and you have read what the script does.

## Checks

The code follows the HMPPS rules and layout, the same as the Funding admin: ESLint with `@ministryofjustice/eslint-config-hmpps`, which includes Prettier. `eslint.config.mjs` has three differences, each with its reason: the tests may replace `console` to read the logs and make requests one after another in a loop; the test set's command-line tool may write to the terminal and call the AI step one at a time in a loop; and the test set may use development packages. Where code breaks a rule on purpose, a comment beside it says why.

| Command             | What it does                                         |
| ------------------- | ---------------------------------------------------- |
| `npm run lint`      | Checks the code against the HMPPS rules, as in the Funding admin, including its layout. `npm run lint-fix` corrects what it can |
| `npm run typecheck` | Checks the TypeScript types in the code, `test/` and `test-set/` |
| `npm run build`     | Compiles the code into JavaScript in `dist/`, and copies the page templates and data file beside it. Clears `dist/` first |
| `npm test`          | Runs the tests                                       |

The tests keep answers in memory. Two tests also use a real Redis, and are skipped unless `TEST_REDIS_URL` is set. To run them locally:

```sh
docker compose up -d --wait
TEST_REDIS_URL=redis://localhost:6379 npm test
```

GitHub Actions runs all four on every pull request and on each change to `main`, with its own Redis, so the Redis tests always run there (see `.github/workflows/pipeline.yml`). The check is called `test`.

## Deploy to Heroku

The app runs on the Heroku app `govuk-business-finding-funding`, in the `government-digital-service` team, as a container image built from the `Dockerfile`. This is the same way the Funding admin is deployed, and the image is the one that will run on the GOV.UK Business platform. Heroku does not build the code: `engines.node` in `package.json` and the Node.js support Heroku offers are not used. Heroku sets `PORT`, and Heroku Redis sets `REDIS_URL`, as before.

### How deployment works

Every change merged to `main` is deployed once the `test` and `docker` checks pass. The `deploy` job in `.github/workflows/pipeline.yml` runs `scripts/deploy-heroku.sh`, which:

1. builds the image for x86_64, the only kind Heroku runs, with the build number, commit and branch
2. pushes it to Heroku's container registry
3. releases it
4. waits for the new release to start, then checks it is still running after Heroku's 60 second start-up limit
5. requests `/health`, and checks it is `UP` and comes from the commit that was deployed

If the build fails, the job fails and the previous release keeps running. If the new release does not start, crashes, or does not answer `/health` as expected, the job puts back the release that was live before, then fails. It does not do so if someone has made a later release in the meantime, for example by changing a setting, because that would undo their change: the job log says so, and shows the command to roll back by hand: `heroku rollback -a govuk-business-finding-funding`.

`scripts/deploy-heroku.sh` is the same as the Funding admin's. Keep the two the same.

To deploy again without a code change, run the **Test and deploy** workflow by hand on `main` from the Actions tab.

### Setting up deployment

This only needs doing once, by someone with access to the Heroku app and admin access to this repository:

1. Create a Heroku API key for this repository only. In Heroku, go to **Account settings > Applications > Authorizations > Create authorization** and give it a description such as "govuk-business/business-finding-funding deploys". Do not use your personal API key.
2. In this repository, go to **Settings > Environments > New environment** and create an environment called `heroku`. Under **Deployment branches and tags**, allow only `main`.
3. In the `heroku` environment, add an environment secret called `HEROKU_API_KEY` containing the key from step 1.
4. Set the app to run container images: `heroku stack:set container -a govuk-business-finding-funding`. The app keeps running as it is until the next deploy.
5. Check that nothing else deploys or changes the app in a way the deploy script does not expect: automatic deploys from GitHub are off (under **Deploy**), preboot is off (`heroku features -a govuk-business-finding-funding`), and there is no `BUILD_NUMBER`, `GIT_REF` or `GIT_BRANCH` config var, which would replace the value in the image.

To revoke deploy access, delete the authorisation in Heroku. To rotate the key, create a new authorisation, update the secret, then delete the old authorisation.

## Licence

[MIT](LICENCE), Crown Copyright (Government Digital Service).
