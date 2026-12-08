# Greenmince Development Guidelines

## Project overview and scope

Greenmince is a local fresh-food ordering and delivery platform. The planned applications are a backend, a Customer frontend, and an Admin frontend. Backend development is the current scope. Do not implement future phases or frontend work unless explicitly requested.

## Technology standards

- The backend uses Node.js, Express.js, MongoDB with Mongoose, and JavaScript ES modules.
- Use Zod for request and environment validation.
- Use Vitest and Supertest for automated tests.
- Use ESLint and Prettier for code quality.
- Do not introduce TypeScript or replace the established technology stack without explicit approval.

## Architecture and module organization

Use a modular monolith organized by business feature. Add only files needed for requested behavior; do not create empty files or unnecessary abstraction layers.

Business modules may contain `module.routes.js`, `module.validation.js`, `module.controller.js`, `module.service.js`, and, when justified, `module.repository.js`.

Preserve the existing centralized models folder. Keep shared middleware in `src/middleware`, external service adapters and shared integrations in `src/services`, reusable focused helpers in `src/utils`, configuration in `src/config`, and background workers in `src/workers`.

Use architectural patterns to solve actual needs, not for theoretical completeness:

- **Modular monolith and feature modules:** keep related business behavior together while retaining clear module boundaries.
- **Controller-Service separation:** controllers orchestrate HTTP input/output; services implement business rules and application workflows.
- **Repository pattern:** add repositories only when database access is complex enough to justify a separate abstraction.
- **Middleware pattern:** use shared middleware for cross-cutting HTTP concerns.
- **Factory pattern:** use factories for Express application construction and objects that need controlled configuration or dependencies.
- **Adapter pattern:** isolate third-party service APIs behind adapters.
- **Strategy pattern:** use when business behavior is genuinely interchangeable at runtime or by configuration.
- **Dependency injection:** use where it improves testability or reduces coupling; avoid passing dependencies through layers without a clear benefit.
- **Event-driven processing:** use events and background jobs where decoupled notifications or deferred work are appropriate.
- **State transitions:** define and enforce explicit valid transitions for orders and payments.
- **Transactions:** use database transactions for critical operations spanning multiple documents when atomicity is required.
- **Idempotency:** protect checkout, payment operations, webhooks, and retryable jobs against duplicate processing.

Do not duplicate business logic. Version HTTP APIs under `/api/v1`. Store monetary values as integer paise.

## Layer responsibilities

- **Routes:** register endpoints and compose route-specific middleware.
- **Validation:** define Zod schemas and validate untrusted request input at system boundaries.
- **Controllers:** translate HTTP requests into application calls and shape HTTP responses; keep them lightweight.
- **Services:** implement business rules, workflows, and coordination across modules.
- **Repositories:** encapsulate complex database access when that separation is justified.
- **Models:** define Mongoose schemas, constraints, and indexes in the centralized models folder.
- **Middleware:** handle reusable HTTP concerns such as authentication, authorization, request validation, and error responses.
- **Utilities:** provide small, focused helpers that are reusable and do not own business workflows.
- **Configuration:** load and validate environment and infrastructure settings in `src/config`.
- **Workers:** execute background jobs and apply appropriate failure handling, retry, and idempotency policies.
- **External integration adapters:** isolate communication and provider-specific behavior for third-party services.

Keep each layer within its responsibility and propagate errors to the layer that can handle them appropriately.

## Coding principles

- Apply SOLID principles where they improve clarity or changeability. Favor DRY, KISS, and YAGNI.
- Separate concerns and give each function and module a focused responsibility.
- Use consistent, descriptive names and readable JavaScript.
- Prefer early returns and guard clauses over unnecessary nesting.
- Avoid magic numbers, unexplained constants, duplicated business logic, premature optimization, and overengineering.
- Comments should explain intent, constraints, or non-obvious decisions rather than restate the code.
- Validate external input at trust boundaries.
- Never trust client-supplied prices, permissions, roles, or payment status; derive or verify authoritative values on the server.
- Maintain backward compatibility where the task requires it.
- Write relevant tests alongside functionality.
- Do not hardcode credentials or environment-specific values.

## Asynchronous programming

- Prefer `async`/`await` for asynchronous operations. Avoid unnecessary `.then()` and `.catch()` chains.
- Use `try`/`catch` when meaningful translation, recovery, cleanup, or handling is needed. Never silently swallow exceptions, and do not add repetitive catches that only rethrow an unchanged error.
- Use `finally` for necessary resource cleanup.
- Run independent asynchronous operations concurrently with `Promise.all` when appropriate; do not parallelize operations with dependencies or ordering requirements.
- Avoid unnecessary `async` declarations. Await asynchronous work or explicitly manage its lifecycle and rejection handling.
- Prevent unhandled promise rejections, including in event listeners and background jobs.
- Use the installed Express version's supported asynchronous error propagation. Avoid redundant async-handler wrappers where native framework support is sufficient.

## Error handling

Use a centralized error-handling design for the backend:

- Represent expected operational failures with a custom application error class carrying an appropriate HTTP status and stable machine-readable code.
- Route errors through centralized Express error-handling middleware and a dedicated not-found middleware.
- Return a consistent API error response structure with safe client-facing messages and codes.
- Use appropriate HTTP status codes and avoid exposing implementation details in responses.
- Return safe validation errors that identify invalid fields without echoing secrets or sensitive input.
- Centralize translation of database and external integration errors into application errors.
- Distinguish expected operational errors from unexpected programming errors.
- Never expose credentials, internal database details, or production stack traces to clients or logs.
- Avoid duplicate error logging across controllers, services, middleware, and the final error handler; log once at the appropriate boundary.
- Controllers and services must propagate errors to centralized handling rather than hiding them.
- Background jobs must record and surface failures appropriately and use bounded, policy-driven retries for retryable errors.

These are architectural requirements. Implement error infrastructure only when requested by the task.

## Environment and security

- Reuse `Greenmince_Backend/.env`; do not create duplicate actual environment files.
- Never expose, log, or commit credentials. Do not print secret values in reports.
- Verify sensitive files are excluded from Git when repository state is available.
- Do not use production databases or credentials during development or testing.
- Do not introduce insecure temporary implementations.
- Enforce authorization and business rules on the server; never rely on client assertions for prices, permissions, or payment state.

## Testing and independent QA

- Add relevant automated tests alongside new functionality. Cover successful behavior, invalid input, failure scenarios, authorization, and business rules as applicable.
- Do not modify tests merely to hide implementation failures. Report actual results and unresolved failures; never claim tests passed unless they ran successfully.
- Implementation and independent QA agents should check:
  - async work is awaited or intentionally managed, with no unhandled rejections;
  - errors propagate correctly and API errors remain consistent and safe;
  - routes, validation, controllers, services, repositories, models, and adapters respect layer responsibilities;
  - inputs are validated and authorization is enforced at trust boundaries;
  - resources are cleaned up when required;
  - tests cover success and failure paths;
  - race conditions, state transitions, and idempotency are handled where relevant;
  - retries are bounded and suitable for the failure type;
  - changes avoid unnecessary complexity and architectural violations.
- Run relevant tests and checks when authorized. Do not run commands that modify files unless the task authorizes those changes.

## Continuous integration

- Keep the backend GitHub Actions CI workflow aligned with the backend lockfile, runtime pin, and required quality checks. CI must use `npm ci`, run without production credentials or live services, and fail on lint, formatting, test, dependency-integrity, or high/critical audit failures.
- CI validates changes; it does not deploy them. Review workflow results before merging. Repository owners must configure branch protection and required status checks after the workflow has completed successfully at least once.

## Git and file changes

- Preserve existing Git history and remote configuration.
- Do not automatically commit or push.
- Do not force-push, reset, or discard existing changes.
- Do not modify unrelated files.
- Report all files created, modified, or deleted.
- Get explicit approval before Git operations that change repository history.
- Install additional dependencies only with explicit approval.

## Codex execution workflow

For every implementation or QA task:

1. Understand the request and inspect relevant existing files.
2. Identify scope and distinguish implementation requirements from verification work.
3. Follow the existing architecture and standards in this document.
4. Implement only requested functionality and avoid unrelated changes.
5. Execute relevant tests and checks when authorized.
6. Report implementation or QA findings, actual verification results, issues, assumptions, and incomplete work.
7. Stop and wait for the next instruction.

Ask for clarification when a business requirement is unclear instead of inventing business rules.

## Completion report

After each implementation or QA task, report:

- Task objective and implementation summary or QA scope.
- Files created, modified, or deleted.
- Dependencies added or changed.
- Tests and checks executed and their actual results.
- Issues or blockers.
- Assumptions and architectural decisions.
- Recommended next step.
