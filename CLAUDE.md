# PUREsuggest Project Overview

## Project Description

PUREsuggest is a Vue 3 scientific literature search tool that suggests publications through citation-based recommendations. Users start with seed papers and receive ranked suggestions based on citations, references, and keyword boosting. Features a responsive design with network visualization, filtering capabilities, and BibTeX export.

## Architecture

- **Framework**: Vue 3 with Composition API
- **State Management**: Pinia stores (`session.js`, `interface.js`, `queue.js`, `author.js`, `modal.js`, `concept.js`, `llm.js`)
- **UI Framework**: Vuetify 4 + Bulma CSS hybrid approach
- **Visualization**: D3.js for network diagrams
- **Build Tool**: Vite
- **Testing**: Vitest with Happy DOM

## Key Components

- `App.vue`: Main application layout with grid-based responsive design
- `NetworkVisComponent.vue`: D3-powered citation network visualization
- `SelectedPublicationsComponent.vue`: User's selected publications list
- `SuggestedPublicationsComponent.vue`: Ranked publication suggestions
- `PublicationComponent.vue`: Individual publication display with metadata
- `FilterMenuComponent.vue`: Advanced filtering interface

## Core Business Logic

- **Domain Models** (`src/core/`):
  - `Publication.js`: Publication model with metadata fetching and scoring
  - `Author.js`: Author aggregation and scoring algorithms
  - `Filter.js`: Publication filtering logic
  - `PublicationSearch.js`: DOI-based search functionality
- **Infrastructure** (`src/lib/`):
  - `Cache.js`: IndexedDB-based caching system
  - `Keys.js`: Keyboard event handling
  - `Util.js`: General utility functions

## Services Layer

- `SuggestionService.js`: Dedicated service for computing publication suggestions (extracted from session store)
- `AiRecommendationService.js`: Builds the prompt for AI recommendations (fitted to the model's context window) and parses the answer; independent of the inference backend
- `AiChatService.js`: Builds the prompt for the AI chat about the session (session data and publications found by searches fitted to the context window, conversation so far) and parses the answer with the keyword searches and changes the model asks for
- `ConceptService.js`: Concept analysis clustering the selected publications by shared keywords, citations, and authors

## LLM Layer (`src/llm/`, TypeScript)

Provider-independent inference for AI features (experimental). The application only uses the `LlmProvider` contract in `types.ts`; all backends stream normalized `ChatEvent`s and raise `LlmError`s.

- **Backends**: `browser.ts` + `browserWorker.ts` (in-browser, Transformers.js in a web worker, WebGPU with WebAssembly fallback), `native.ts` (Ollama via its native API, LM Studio and llama.cpp via `openaiCompatible.ts`, server discovery), `cloud.ts` (own API key: OpenAI-compatible services and Anthropic via its SDK), `openRouterLogin.ts` (login with OpenRouter as alternative to entering a key: OAuth with PKCE in a second window, which hands the code back through a `BroadcastChannel`; `main.js` handles the return)
- **Shared**: `transport.ts` (fetch/streaming, error normalization), `chat.ts` (`completeChat`, JSON answer parsing), `catalog.ts` (preferred developers, browser models, cloud services), `selection.ts` (device detection, recommended setup)
- **Store**: `stores/llm.js` holds the chosen mode/model, API keys (only persisted on request), consent for remote processing, and measured speeds; `generate()` is the entry point for features
- **UI**: `LlmSettingsModalDialog.vue` with `components/llm/*`, `AiRecommendationModalDialog.vue`, `AiChatModalDialog.vue`
- **Rules**: prompts never leave the device without the user's explicit choice and consent (no automatic local-to-cloud fallback); only models of preferred developers (`catalog.ts`) are recommended or selected automatically; state where data is processed (local vs. cloud) in the UI

## Composables (Vue 3)

- `useAppState.js`: Core application logic extracted from stores (session management, suggestions, queuing)
- `useModalManager.js`: Modal dialog management and state coordination
- `useAiRecommendations.js`: Runs AI recommendations on the suggestions: tagging them, or auto-selecting in steps with suggestions recomputed after each step; the model may ask for more suggestions to be loaded; while a run is in progress, `AiActivityPanel.vue` replaces the loading indicator and shows the model's reasoning, choices, and actions per step (`interfaceStore.aiRun`), and each run ends with its report in `AiReportModalDialog.vue`
- `useAiChat.js`: Runs a turn of the AI chat (`AiChatModalDialog.vue`, conversation in `sessionStore.aiChatMessages`): shows the answer while it is written, runs the keyword searches the model asks for (`PublicationSearch`, a limited number per message, results handed back to the model) and selects the found publications it picks, applies the changes it asks for (keywords, filters), and marks the publications an answer singles out as AI recommended, each undoable; the landing page opens the chat with the described topic ("Search with AI"), so that a session can be started from scratch
- `useDialogFocusReturn.js`: Returns keyboard focus to where it was when a dialog closes

## Testing Strategy

- **Framework**: Vitest with Happy DOM for unit tests
- **Browser Testing**: Puppeteer for performance testing and UI automation
- **Test Organization**:
  - `tests/unit/` - Component and utility tests
  - `tests/performance/` - Load and rendering benchmarks using Puppeteer
  - `tests/helpers/` - Shared test utilities and mock factories
  - `tests/README.md` - Comprehensive testing best practices guide

### Running Tests

**Prerequisites**: The browser-based performance test (`tests/performance/browser.test.js`) starts its own development server on port 8080.

**Unit Tests**:

- `npm test` - Run all unit tests once
- `npm run test:watch` - Run tests in watch mode for development
- `npm run test:ui` - Launch interactive Vitest UI (needs `@vitest/ui`, not installed by default)
- `npm run test:coverage` - Generate coverage report (needs `@vitest/coverage-v8`, not installed by default)

**Performance Tests**:

- `npm run test:perf` - Run performance benchmarks using Puppeteer
- `npm run test:perf:watch` - Watch mode for performance tests

**All Tests**:

- `npm run test:all` - Run both unit and performance test suites

**Testing Best Practices**: See [tests/README.md](tests/README.md) for detailed guidelines on:

- Behavior-driven testing patterns
- Mock factories and utilities (`testUtils.js`)
- Store mocking patterns
- Anti-patterns to avoid

## Development Commands

- `npm run dev` - Development server (port 8080)
- `npm run build` - Production build
- `npm run lint` - ESLint code checking
- `npm run typecheck` - TypeScript check of the LLM layer (`src/llm`)
- `npm run preview` - Preview production build

## Data Flow

1. **Selection**: Users select publications via DOI or search
2. **Citation Fetching**: Publications fetch citation/reference metadata
3. **Suggestion Generation**: Algorithm computes ranked suggestions based on citation overlap
4. **Keyword Boosting**: Users can boost rankings with keywords
5. **Filtering**: Advanced filters applied to both selected and suggested publications
6. **Visualization**: Network diagram shows citation relationships
7. **Export**: Session state and BibTeX export capabilities

## State Management (Refactored Architecture)

- **Session Store**: Selected publications, excluded publications, suggestions, filters, boost keywords, active publication
- **Queue Store**: Temporary queues for batch operations (add/exclude publications)
- **Author Store**: Independent author aggregation and scoring (extracted from session store)
- **Interface Store**: UI state, loading states, mobile responsiveness, desktop layout (auto or manual) and panel sizes (persisted in localStorage)
- **Modal Store**: Modal dialog states and search provider configuration
- **Concept Store**: Concepts computed for the selected publications and their preview
- **LLM Store**: Inference mode (browser, native, cloud), model, and generation settings (persisted in localStorage), detected device and local servers
- **useAppState Composable**: Business logic layer coordinating between stores (session management, suggestion computation, queuing operations)
- **useModalManager Composable**: Modal dialog management and state coordination

## Performance Features

- Lazy loading of publication metadata
- Pagination for suggestions (`PAGINATION.LOAD_MORE_INCREMENT`)
- IndexedDB caching with LZ-string compression
- Performance monitoring with timing logs
- Memory usage tracking

## API Integration

- Multiple publication databases via DOI resolution
- Fallback strategies for metadata fetching
- Rate limiting and error handling
- Cache-first data loading strategy

## Best Practices

- Keep commit or PR messages short and concise, avoid to comment on things that were tested but then not considered
- Avoid functions of minimal size and unnecessary redirection layers
- Don't add comments if something is fixed or not done anymore
- Add tests whenever appropriate, but try to keep them concise and focused on the most important issues
- Always clean up obsolete code or unnecessary comments
- Act on failing tests immediately to prevent technical debt and maintain code quality
- For a bug, try to first write a test to reproduce it, then fix it (TDD)
- Generate commit messages based on actual diffs (not memory)
- Always test, lint, and type-check before committing any bigger changes
- Never ignore failing tests.
- For implementing new features or fix bugs, work in a test-driven style whenever possible.

## Design Principles

- "selected" identifies through primary color (turquoise), "suggested" through info color (cyan), AI features through the AI color (pink; `--ai-color`, `has-background-ai`, `has-text-ai`, dialog `header-color="ai"`)
- Avoid functions of minimal lenght and logic (unecessary indirection)
- Do not use config objects to hide complex parameter setups in function calls.
- Don't run dev mode yourself (npm run dev)
- Make sure to adapt tests along with changes in the project.
- Use Vue 3 Composition API for new components

## UI Framework Guidelines

- **Primary UI**: Use Vuetify 4 components over Bulma CSS when possible
- **Text Fields**: Use default variant (no variant attribute) for standard inputs
- **Button Alignment**: Use `v-slot:append-inner` for buttons inside text fields, not `v-slot:append`
- **Density**: Use `density="compact"` for space-efficient layouts
- **Neutral Styling**: Use neutral colors (`is-light`, `default`) instead of accent colors for secondary actions
- **Tooltips**: Use `v-tippy` directive (Tippy.js) instead of Vuetify's `v-tooltip` component
- **Accessibility**: Icon-only buttons/links get their `aria-label` from the `v-tippy` text automatically (`src/lib/TooltipLabels.js`); give icon-only controls without tooltip an explicit `aria-label`, and make clickable non-button elements focusable (`tabindex`, `role`, Enter/Space handling)
- **Dialog keyboard support**: `ModalDialog` navigates entries marked `dialog-item` with arrow keys, focuses `dialog-initial-focus` (the preselected next step) on opening, and emits other keys as `dialogKey` (event, entry index) for dialog shortcuts; reuse the main shortcut letters (e.g., via `handlePublicationKey` from `Keys.js`), call `preventDefault()` on handled keys, and list new shortcuts in `KeyboardControlsModalDialog.vue`

## Others

- prefix unused vars only if removing is not possible
- Don't use parameter, config, or context objects to hide complex parameter setups of functions
