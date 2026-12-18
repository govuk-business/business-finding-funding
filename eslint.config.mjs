import hmppsConfig from '@ministryofjustice/eslint-config-hmpps'

// The HMPPS rules, as in the Funding admin, with three differences, because
// this website's tests use Node.js's own test runner rather than Jest, and it
// has a command-line tool for the AI step's test set.
export default [
  ...hmppsConfig({
    // The test set is run with development tools only.
    extraPathsAllowingDevDependencies: ['test-set/**'],
  }),
  {
    name: 'find-funding-tests',
    files: ['test/**/*.ts'],
    rules: {
      // A test replaces console.log, console.warn or console.error to read
      // what the website logs, or to keep expected errors out of the output.
      'no-console': 'off',
      // A test makes requests one after another on purpose, as a visitor
      // would, so each depends on the one before.
      'no-await-in-loop': 'off',
    },
  },
  {
    name: 'find-funding-test-set',
    files: ['test-set/**/*.ts'],
    rules: {
      // A command-line tool, which writes its report to the terminal.
      'no-console': 'off',
      // Calls the AI step one at a time, so the cost and the rate limit stay
      // under control.
      'no-await-in-loop': 'off',
    },
  },
]
