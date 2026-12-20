const production = { path: '^src/', pathNot: ['\\.test\\.[cm]?[jt]sx?$', '^src/test-support/'] };
module.exports = {
  forbidden: [
    { name: 'no-production-cycles', severity: 'error', from: production,
      to: { circular: true, path: '^src/', pathNot: ['\\.test\\.[cm]?[jt]sx?$', '^src/test-support/'], viaOnly: { pathNot: ['\\.test\\.[cm]?[jt]sx?$', '^src/test-support/'] } } },
    { name: 'no-production-to-test', severity: 'error', from: production,
      to: { path: ['\\.test\\.[cm]?[jt]sx?$', '^src/test-support/', '^tests/'] } },
    { name: 'no-calculation-to-ui', severity: 'error', from: { path: '^src/calculation/', pathNot: '\\.test\\.[cm]?[jt]sx?$' },
      to: { reachable: true, path: ['^src/.*\\.(tsx|css)$', '^node_modules/react/', '^node_modules/react-dom/'] } },
  ],
  options: { tsConfig: { fileName: 'tsconfig.json' }, doNotFollow: { path: 'node_modules' }, tsPreCompilationDeps: 'specify', extraExtensionsToScan: ['.css'] },
};
