import { defaultExclude, defaultInclude, defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tsconfig from './tsconfig.json' with { type: 'json' };

const nodeTests = [
  'architecture/**/*.test.ts',
  'src/{calculation,workbook,application/core,infrastructure/persistence}/**/*.test.ts',
  'src/grid/{axisDropGeometry,cellInteraction,cellInteraction.reconciliation,cellNavigation,clipboardPayload,gridAxisMetrics,gridAxisMotion,gridAxisProjection,gridCellReveal,gridGeometry,gridNavigationShortcuts,gridRangeReveal,gridSelectionPresentation,sheetGridModel}.test.ts',
  'src/workspace/{extractionStacking,formattingActions,formattingShortcuts,maximiseState,minimapGeometry,navigationStageCoordinator,navigationViewportMotion,NumberFormatControls,NumberFormatControls.colourState,NumberFormatControls.costEvidence,NumberFormatControls.projectionContract,sheetCreationPlacement,sheetRenderingMode,workspaceFrameVirtualization}.test.ts',
  'src/reference-navigation/{contextualReferenceProjection,formulaInspection,navigationHistory,storedFormulaInspection}.test.ts',
  'src/app/{errorCellText,errorTraceProjection,extractionFeedback,extractionGeometry,extractionRequest,extractionSelection,formulaPanelValues,gridFocusLease,modelColumnPresentation,modelFormulaType,navigationTransport,navigationTransportStages,sheetValidationMessage,workbookErrors,workspaceSelection}.test.ts',
  'src/application/react/{axisReorder,modelTransitionRejection,recordDeletionContract,submitRecordDeletion}.test.ts',
  'src/shared/keyboard/keymap.test.ts',
  'src/reference-navigation/formulaQuotedRecovery.test.ts',
  'tests/formulaEditorMetrics.test.ts',
];

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: Object.entries(tsconfig.compilerOptions.paths).map(([alias, [target]]) => ({
      find: new RegExp(`^${alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('\\*', '(.*)')}$`),
      replacement: `/${target.slice(2).replace('*', '$1')}`,
    })),
  },
  server: {
    port: 5173,
    watch: {
      ignored: ['**/coverage/**'],
    },
    proxy: {
      '/api': {
        target: 'http://localhost:8080',
        changeOrigin: true,
      },
    },
  },
  test: {
    // Pure contracts do not need a browser or React Testing Library.
    // Keep the Node and JSDOM projects disjoint and merge their coverage.
    projects: [
      { extends: true, test: { name: 'node', environment: 'node', include: nodeTests } },
      { extends: true, test: { name: 'jsdom', environment: 'jsdom', include: defaultInclude, exclude: [...defaultExclude, ...nodeTests] } },
    ],
    setupFiles: './src/test-support/setup.ts',
    // Two isolated workers reduce coverage wall time without oversubscribing the
    // CPU-heavy rendered suites. Separate Vitest invocations keep separate reports.
    maxWorkers: 2,
    // App integration files exercise real keyboard and focus behavior. Under coverage,
    // parallel workers can make those interactions exceed Vitest's short default.
    testTimeout: 15_000,
    coverage: {
      provider: 'v8',
      // Concurrent Vitest processes otherwise share coverage/.tmp and can remove
      // each other's intermediate V8 payloads before report generation.
      reportsDirectory: `coverage/${process.pid}`,
      reporter: ['text', 'html', 'json', 'lcov', 'cobertura'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        'src/app/main.tsx',
        'src/test-support/**',
        'architecture/**',
        'src/**/*.test.ts',
        'src/**/*.test.tsx',
      ],
      thresholds: {
        lines: 95,
        functions: 95,
        branches: 95,
        statements: 95,
      },
    },
  },
});
