import hmppsConfig from '@ministryofjustice/eslint-config-hmpps'

// The HMPPS rules, as in the Funding admin. The test set is run with
// development tools only, so it may use them.
export default hmppsConfig({
  extraPathsAllowingDevDependencies: ['test-set/**'],
})
