# TypeScript and Node.js for Java developers

What you will meet in this code if you know Java and Spring, and where the two differ. It is not a course in TypeScript. It covers what this repository uses, with examples from it.

## The short version

The website is a server, like a Spring Boot application. A request comes in, code runs, and a page of HTML goes back. There is very little JavaScript in the browser.

The pieces are smaller than their Spring equivalents, and less is done for you. There are no annotations, no dependency injection container and no component scanning. Everything is an ordinary function call that you can follow by reading.

## What corresponds to what

### Tools

| In Java | Here | What is different |
| ------- | ---- | ----------------- |
| The JVM | Node.js | It runs JavaScript. TypeScript is compiled to JavaScript first |
| Gradle and Maven Central | npm and the npm registry | `npm install` is a step you run yourself |
| `build.gradle.kts` | `package.json` | It lists the libraries, and the commands under `scripts` |
| A lock file or a BOM | `package-lock.json` | The exact version of every library. Commit it. Never edit it by hand |
| The Gradle cache | `node_modules` | A folder in the repository, not committed. Delete it and run `npm install` if in doubt |
| `./gradlew bootRun` | `npm run dev` | Restarts when you save a file |
| `./gradlew test` | `npm test` | |
| `javac` | `tsc`, run by `npm run typecheck` and `npm run build` | See [Types are only checked when you ask](#types-are-only-checked-when-you-ask) |
| The jar | The `dist` folder, which holds the compiled code, the page templates and the data file, with `node_modules` beside it | Nothing is packed into one file |
| Checkstyle and Spotless | ESLint and Prettier, run by `npm run lint` | The HMPPS rules and layout, as in the Funding admin. `npm run lint-fix` corrects the layout |

### In the code

| In Java and Spring | Here | Where to look |
| ------------------ | ---- | ------------- |
| Spring Boot and Spring MVC | Express | `server/app.ts` |
| `main` and `SpringApplication.run` | `server.ts` | Under 20 lines |
| A `@RestController` method | A route handler: `router.get('/path', (req, res) => { ... })` | `server/routes/journey/routes.ts` |
| A servlet filter | Middleware: `app.use((req, res, next) => { ... })` | The `setUp*.ts` files in `server/middleware`, in the order `server/app.ts` adds them |
| `@ControllerAdvice` | The error handler, which is the last `app.use` and takes four arguments | `server/errorHandler.ts` |
| `application.yml` and `@Value` | `server/config.ts`, which reads `process.env` | One function, `loadConfig` |
| `@Configuration` and the container | `createServices` in `server/services/index.ts` | Objects are made by hand and passed as arguments |
| An interface with a real and a fake implementation | The same | `CompaniesHouse` in `server/data/companiesHouse.ts` |
| Thymeleaf | Nunjucks templates | `server/views`: `pages` and `partials` |
| `HttpSession` | `req.session.answers` | `server/middleware/session.ts`, with the stores in `server/data/sessionStore.ts` |
| A record | An `interface` or a `type` | `Answers` in `server/routes/journey/answers.ts` |
| An enum | A union of strings: `'loan' \| 'grant' \| 'equity'` | `server/data/funding/schemes.ts` |
| `Optional<T>`, `@Nullable` | `T \| undefined`, or a `?` after the name | `Config` in `server/config.ts` |
| `CompletableFuture<T>` | `Promise<T>`, with `async` and `await` | Every route that calls an outside service |
| JUnit and AssertJ | `node:test` and `node:assert`, which come with Node.js | The `test` folder |
| `@SpringBootTest` with a random port | `startServer()` in `test/helpers.ts` | Starts the real website for a test |
| Mockito | Rarely needed. A made-up version of a service is passed in | `test/helpers.ts` |

## Six things that will surprise you

### 1. A type describes a shape, not a class

In Java, an object is a `Company` because it was made by `new Company(...)`. In TypeScript, an object is a `Company` if it has the right properties. Nothing has to declare that it implements anything.

```ts
export interface CompaniesHouse {
  search: (term: string) => Promise<CompanySearchResult[]>
  getCompany: (number: string) => Promise<Company | undefined>
}
```

Anything with those two functions is a `CompaniesHouse`. The stand-in used when there is no key is not a class at all. It is an object written out in place:

```ts
export const missingCompaniesHouse: CompaniesHouse = {
  search: async () => { throw new LoggableError('COMPANIES_HOUSE_API_KEY is not set') },
  getCompany: async () => { throw new LoggableError('COMPANIES_HOUSE_API_KEY is not set') }
}
```

This is why you will see far fewer classes than in Java. Most values are plain objects, and most code is functions.

### 2. Types are gone when the code runs

TypeScript's types exist only while the code is checked. The JavaScript that runs has none. Nothing checks at run time that a value has the type the code says.

In Java, Jackson fails if the JSON does not fit your class. Here, `await res.json()` gives you whatever arrived, and the type you give it is only a claim. So data from outside is checked by code written for the purpose:

- settings, in `loadConfig` in `server/config.ts`
- the funding schemes, in `checkFunding` in `server/data/funding/schemes.ts`
- what the AI step returns, in `server/data/interpreter/interpreter.ts`
- every form, in its route handler

When you bring data in from anywhere, check it. The compiler will not.

### 3. Types are only checked when you ask

`npm run dev` and `npm test` run the code without checking its types, so that they start quickly. Code with a type error still runs, and its tests can still pass.

`npm run typecheck` is what checks them. Run it before you push. GitHub Actions does.

### 4. One thread, and nothing waits

Java gives each request a thread, and a call to a database blocks it. Node.js has one thread for all requests, and nothing is allowed to block it. A call to an outside service returns a `Promise` at once, and the result arrives later.

`async` and `await` make this read like ordinary code:

```ts
router.post('/business-name', async (req, res) => {
  // ...
  await save(req, answers)
  res.redirect('/select-business')
})
```

The rule to remember: if a function returns a `Promise`, put `await` in front of the call. Without it the code carries on before the work is done, and an error in it is lost.

When you use the result, the types catch a missing `await`: you have a `Promise` where you wanted a value, and `npm run typecheck` reports it. When you do not use the result, as with `save` above, nothing warns you. Look for it when you review a change.

An error thrown in an `async` handler goes to the error handler in `server/errorHandler.ts`, which shows the "Sorry, there is a problem" page. So handlers here have no `try` and `catch` unless they do something particular with the error.

### 5. There are two kinds of nothing

JavaScript has both `null` and `undefined`. This code uses `undefined` almost everywhere: a setting that is not set, an answer not yet given, a company that was not found.

A `?` after a property name means it may be missing:

```ts
export interface Config {
  port: number
  production: boolean
  sitePassword?: string
  // ...
}
```

The compiler will not let you use `sitePassword` as a string until you have checked it. That is the same protection `@Nullable` gives in the Java API, except that here the build does check it.

Three operators deal with missing values, and you will see them constantly:

| You write | It means |
| --------- | -------- |
| `answers.company?.number` | The number, or `undefined` if there is no company |
| `req.session.answers.companySearch ?? ''` | The search, or an empty string if there is none |
| `{ ...answers, companySearch: value }` | A copy of `answers` with one property changed |

The last is how a record is changed here: by making a new one. Nothing is modified in place.

### 6. No container, no annotations

Spring finds your classes, makes them and joins them up. Here, that is done by hand in one function, `createServices` in `server/services/index.ts`:

```ts
if (config.companiesHouseApiKey) {
  companiesHouse = new CompaniesHouseApi(config.companiesHouseApiKey)
} else if (config.production) {
  companiesHouse = missingCompaniesHouse
} else {
  console.warn('COMPANIES_HOUSE_API_KEY is not set, so made-up companies will be used')
  companiesHouse = new FakeCompaniesHouse()
}
```

Every outside service follows this pattern, with three versions:

- **the real one**, used when its key is set
- **a made-up one**, used on a laptop when it is not
- **one that fails with a clear message**, used in production when it is not, so a missing setting cannot go unnoticed

The services are then passed to the code that needs them as ordinary arguments. A test passes its own, which is why nothing needs mocking.

## Reading a page from end to end

Every question page has a route and a template. This is `/business-name`.

The route, in `server/routes/journey/routes.ts`, shortened a little:

```ts
router.get('/business-name', (req, res) => {
  res.render('pages/journey/businessName', { backLink: '/', value: req.session.answers.companySearch })
})

router.post('/business-name', async (req, res) => {
  const value = field(req, 'companyName')
  let error

  if (!value) error = 'Enter your company name'
  else if (value.length > MAX_SEARCH_LENGTH) error = `Company name must be ${MAX_SEARCH_LENGTH} characters or less`

  if (error) {
    return res.status(400).render('pages/journey/businessName', { backLink: '/', value, error: { text: error, href: '#companyName' } })
  }
  // ...
  await save(req, { ...answers, companySearch: value })
  res.redirect('/select-business')
})
```

- `GET` shows the form, filled in with any answer already given.
- `POST` checks what was sent. If it is wrong, it shows the form again with status 400 and an error. If it is right, it saves the answer and redirects to the next page.

That is the whole pattern, and every form page follows it.

The template, in `server/views/pages/journey/businessName.njk`, shortened a little:

```njk
{% extends "partials/journeyLayout.njk" %}

{% set title = "What is your company called?" %}

{% block page %}
  <form method="post" action="/business-name" novalidate>
    {{ govukInput({
      label: { text: title, classes: "govuk-label--l", isPageHeading: true },
      hint: { text: "Enter the name as it appears on Companies House" },
      id: "companyName",
      name: "companyName",
      value: value,
      errorMessage: error and { text: error.text }
    }) }}

    {{ govukButton({ text: "Search" }) }}
  </form>
{% endblock %}
```

- `extends` is template inheritance, as in Thymeleaf layouts.
- `govukInput` and `govukButton` are components from GOV.UK Frontend. You pass them options and they produce the HTML, with the right classes and accessibility attributes. You rarely write HTML for a form by hand.
- `value` and `error` are what the route passed to `res.render`.

The [GOV.UK Design System](https://design-system.service.gov.uk/components/) documents every component, with the options each takes.

## Reading a test

Tests start the real website on a spare port, with made-up services, and use it as a browser would. This is from `test/journey.test.ts`:

```ts
async function choose (b: Browser, companyNumber: string): Promise<void> {
  assertRedirect(await b.post('/business-name', { companyName: 'example' }), '/select-business')
  assertRedirect(await b.post('/select-business', { companyNumber }), '/confirm-business')
}
```

`Browser` is a small class in `test/helpers.ts` that sends requests and keeps cookies between them. It is the equivalent of `WebTestClient` in the Java API's tests, and the approach is the same: test through HTTP, not by calling functions.

## Syntax you will meet

| You see | It is |
| ------- | ----- |
| `const x = 1` | A variable that cannot be reassigned. Use it unless you must reassign, then use `let` |
| `(a, b) => a + b` | A function, like a Java lambda. Most functions here are written this way or with `function` |
| `` `Hello ${name}` `` | A string with a value put into it. Note the backticks |
| `{ name, age }` | Short for `{ name: name, age: age }` |
| `const { answers } = req.session` | Takes the `answers` property out into a variable |
| `import { createApp } from './app'` | Uses something another file exports. One file is one module |
| `export function ...` | Makes it available to other files. Anything not exported is private to its file |
| `value as Company` | Tells the compiler to treat a value as a type. It checks nothing, so avoid it |
| `===` and `!==` | Equal and not equal. Always use these, never `==` |

## Where to learn more

- [The TypeScript Handbook](https://www.typescriptlang.org/docs/handbook/intro.html). Read "The Basics" and "Everyday Types" first.
- [Express](https://expressjs.com/), for routes and middleware.
- [Nunjucks](https://mozilla.github.io/nunjucks/templating.html), for the templates.
- [GOV.UK Design System](https://design-system.service.gov.uk/), for the components and the patterns for pages.
