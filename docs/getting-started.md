# Getting started

This takes you from a new laptop to the website running locally, its tests passing, and a first change made. Allow about 20 minutes.

It is written for a developer who knows Java and has not used TypeScript or Node.js. Nothing here needs you to know them yet. [TypeScript and Node.js for Java developers](typescript-for-java-developers.md) explains what you will see in the code.

## 1. What you need

| You need | Why | How to check |
| -------- | --- | ------------ |
| Node.js 26 | It runs the code, as the JVM runs Java | `node -v` shows `v26` |
| npm 11.21 or later | It fetches the libraries, as Gradle does. It comes with Node.js: a recent Node.js 26 has a new enough one | `npm -v` shows `11.21` or later |
| Git, and access to the `govuk-business` organisation on GitHub | To get the code and open pull requests | You can open this repository |
| An internet connection | The postcode pages call a real service, even locally | |

You do not need Docker, a database or any keys to run the website. It uses made-up stand-ins for everything it has no key for.

### Installing Node.js

The version is in the file `.nvmrc`. A version manager reads it, which saves you choosing: in this folder, `nvm install` or `fnm install` installs the right version.

### On a department laptop

The department's web filter re-signs secure connections. Node.js does not trust it unless told to use the certificates the laptop itself trusts. Without this, the postcode pages fail with an error page and the terminal shows `fetch failed`.

Add this line to your shell profile, for example `~/.zshrc`, and open a new terminal:

```sh
export NODE_USE_SYSTEM_CA=1
```

Never switch certificate checking off to get past an error like this.

## 2. Get the code and run it

```sh
git clone git@github.com:govuk-business/business-finding-funding.git
cd business-finding-funding
npm install
npm run dev
```

- `npm install` downloads the libraries into a folder called `node_modules`. It is the same step as Gradle fetching dependencies, but you run it yourself: once at the start, and again whenever `package.json` changes.
- `npm run dev` starts the website, and restarts it each time you save a file.

It is ready when it prints `Listening on port 3000`. Before that it prints a line for each stand-in it is using:

```text
COMPANIES_HOUSE_API_KEY is not set, so made-up companies will be used
NOTIFY_API_KEY is not set, so emails will not be sent
REDIS_URL is not set, so answers will be kept in memory and lost when the app restarts
ANTHROPIC_API_KEY is not set, so describing a business in your own words uses a made-up AI step, which only looks for key words
SITE_PASSWORD is not set, so password protection is turned off
SESSION_SECRET is not set, so answers will be lost when the app restarts
```

These are expected. They are the website telling you what is real and what is not.

## 3. Use it

Open http://localhost:3000 and go through it as a business would.

1. Choose **Start now**.
2. Search for the company `example`. There are three made-up companies. Choose **EXAMPLE BAKERY**.
3. Confirm it, and use its registered address. This looks the postcode up with a real service.
4. Answer the questions about sector, purpose, amount and timing.
5. Check your answers, and see the funding schemes.

The schemes are made up as well. They come from the file `data/funding-schemes.json`, and a warning on the page says so.

Then go back to the start and try the other way in, **describe your business in your own words**. Locally this uses a stand-in that only looks for key words, and the page says so.

Your answers are lost each time the website restarts, which is each time you save a file. That is what two of the lines above are telling you. [Step 5](#5-use-the-real-things-one-at-a-time) shows how to keep them.

## 4. Run the checks

```sh
npm run lint
npm run typecheck
npm test
npm run build
```

| Command | What it does | In Java terms |
| ------- | ------------ | ------------- |
| `npm run lint` | Checks the code against the HMPPS rules, including its layout. `npm run lint-fix` corrects the layout for you | Checkstyle or Spotless |
| `npm run typecheck` | Checks the types in the code and the tests. It reports nothing if all is well | Compiling, without keeping the result |
| `npm test` | Runs the tests, in about 10 seconds | `./gradlew test` |
| `npm run build` | Compiles the TypeScript into JavaScript in the `dist` folder | `./gradlew assemble` |

Two tests are skipped unless a Redis server is running. That is expected.

**Run `npm run typecheck` before you push.** This is the thing most likely to catch you out. `npm run dev` and `npm test` run the code without checking its types, to be quick. So a type error does not stop the website or fail a test. GitHub Actions runs all four commands, and will fail on it.

## 5. Use the real things, one at a time

Each stand-in can be swapped for the real thing with a setting. You do not need any of these to work on most pages.

### Keep your answers between restarts

Run a Redis server in Docker, and give the website a fixed secret for its cookie:

```sh
docker compose up -d --wait
REDIS_URL=redis://localhost:6379 SESSION_SECRET=any-long-local-value npm run dev
```

### Real funding schemes, from the funding data API

Follow the getting started guide in the [funding data API](https://github.com/govuk-business/bus-finding-funding-api) until it is running on port 8080. Then, with the two repositories side by side:

```sh
export FUNDING_API_URL=http://localhost:8080
export FUNDING_API_TOKEN="$(cd ../bus-finding-funding-api && scripts/issue-token.sh --client find-funding --days 1)"
npm run dev
```

The website now reads the schemes from the API, and sends the token with each request. If the token is missing or wrong, the results page fails and the terminal says to check `FUNDING_API_TOKEN`.

### The rest

The [README](../README.md#settings) lists every setting. Real company searches need a Companies House key, sending email needs a GOV.UK Notify key, and the real AI step needs a key that costs money to use. Ask the team before using any of them. Never put a key in a file in this repository.

## 6. Find your way around

Read these, in this order.

| File | What to notice |
| ---- | -------------- |
| `package.json` | The commands under `scripts`, and the seven libraries the website runs on |
| `server.ts` | Where it starts: read the settings, build the app, listen, and stop cleanly when asked |
| `server/config.ts` | Every setting, read in one place |
| `server/services/index.ts` | Which version of each outside service is used |
| `server/app.ts` | The order a request passes through. Each step is a `setUp*.ts` file in `server/middleware` |
| `server/routes/journey/steps.ts` | The order of the questions, and the rule for which page comes next |
| `server/routes/journey/routes.ts` | The pattern every question page follows. Start with `/business-name` |
| `server/views/pages/journey/businessName.njk` | The page for that route. It is built from GOV.UK Frontend components |
| `test/journey.test.ts` | How a test starts the real website and uses it as a browser would |

[Overview](overview.md) explains how they fit together.

## 7. Make a change

A good first change is one you can see. Try this, and then throw it away:

1. With `npm run dev` running, open `server/routes/journey/routes.ts` and find `Enter your company name`.
2. Change the wording and save. The website restarts.
3. Go to http://localhost:3000/business-name and choose **Search** with nothing typed in. Your wording is shown.
4. Run `npm test`. One test fails, because the wording of each error message is checked.
5. Put the wording back.

For a real change:

1. **Start from a Jira ticket.** The branch name, every commit message and the pull request title start with its key, for example `FF-206: Send a token to the funding data API`.
2. **Write the test with the change.** Tests start the real website and use it over HTTP. Copy the nearest existing test.
3. **Run `npm run lint`, `npm run typecheck`, `npm test` and `npm run build`** before you push.
4. **Open a pull request.** It needs the checks to pass and an approval from another member of the team.

The layout follows the HMPPS rules, as in the Funding admin: two spaces, single quotes, no semicolons, and lines up to 120 characters. Run `npm run lint-fix` and it is done for you. Most editors can do it when you save, with the ESLint extension.

## When something goes wrong

| What you see | Why | What to do |
| ------------ | --- | ---------- |
| `tsx: command not found` or `Cannot find module` as it starts | The libraries are not installed, or `package.json` has changed | Run `npm install` |
| A postcode page shows "Sorry, there is a problem with the service", and the terminal shows `fetch failed` | Node.js does not trust the department's web filter, or you are offline | See [On a department laptop](#on-a-department-laptop) |
| `npm install` stops with an unsupported engine | You have a different version of Node.js or npm | Install Node.js 26, which comes with a new enough npm. See [Installing Node.js](#installing-nodejs) |
| `npm install` stops because a package has install scripts | A new package wants to run a script when it is installed | See "Adding a package" in the [README](../README.md#adding-a-package) |
| `EADDRINUSE` as it starts | Something is already using port 3000, often another copy of the website | Stop it, or run `PORT=3001 npm run dev` |
| You are sent back to the first question after saving a file | Answers are kept in memory, and the website restarted | Expected. See [Keep your answers between restarts](#keep-your-answers-between-restarts) |
| The website runs and the tests pass, but GitHub Actions fails | A type error. Running the code does not check types | Run `npm run typecheck` |
| A change to a page does not show | The browser has an old copy, or the website did not restart | Reload the page. Check the terminal for an error |
| The results page fails after you set `FUNDING_API_URL` | The API is not running, or the token is missing or has expired | Read the terminal, which says which. Issue a new token |

## Where to go next

- [TypeScript and Node.js for Java developers](typescript-for-java-developers.md), for what you will see in the code.
- [Overview](overview.md), for how the website is put together.
- The [README](../README.md), for every setting and route, the AI step and deployment.
- The [GOV.UK Design System](https://design-system.service.gov.uk/), for the components the pages are built from.
